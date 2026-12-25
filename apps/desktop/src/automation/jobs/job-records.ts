/**
 * Module: automation/jobs/job-records
 * Responsibility: job registry state, lifecycle bookkeeping, reads, waiting, cancellation and teardown.
 * Boundary: operates on the registry context and JobRecord state; job admission stays in job-registry.
 */
import { jobTerminal, type JobOutput, type JobView } from '@workspace/shared/capabilities'
import type { JobOutcome, JobRecord, JobRegistryOptions } from './job-types.ts'

/** Mutable registry context shared by admission, access and lifecycle modules. */
export interface JobRegistryContext {
  options: JobRegistryOptions
  records: Map<string, JobRecord>
  closingOwners: Set<string>
  state: { closing: boolean; access: number }
}

/** Create an empty registry context bound to lifecycle persistence callbacks. */
export const createJobRegistryContext = (options: JobRegistryOptions): JobRegistryContext => ({
  options,
  records: new Map(),
  closingOwners: new Set(),
  state: { closing: false, access: 0 },
})

/** Clone a job view so callers cannot mutate registry bookkeeping. */
export const jobView = (job: JobRecord): JobView => structuredClone(job.view)

/** Resolve a job record only for its owning scope, rejecting unavailable ids. */
export const expectJob = (ctx: JobRegistryContext, id: string, owner: string): JobRecord => {
  const job = ctx.records.get(id)
  if (!job || job.view.owner !== owner) throw new Error('Job is unavailable to this owner')
  return job
}

/** Trim retained output bytes at a UTF-8 boundary and preserve earliest offset metadata. */
export const trimJob = (job: JobRecord, bytes: number): void => {
  if (job.buffer.length <= bytes) return
  let start = job.buffer.length - bytes
  while (start < job.buffer.length && (job.buffer[start]! & 0xc0) === 0x80) start++
  job.buffer = Buffer.from(job.buffer.subarray(start))
  job.view.output.earliest = job.view.output.total - job.buffer.length
}

const pruneJobs = (ctx: JobRegistryContext): void => {
  const consumed = [...ctx.records.values()].filter(
    (job) =>
      jobTerminal(job.view.status) && job.cleanupConfirmed && job.saved && !job.collectors && !job.notices && job.cursor === job.view.output.total && (job.result === undefined || job.resultDelivered),
  )
  let bytes = consumed.reduce((sum, job) => sum + job.buffer.length + Buffer.byteLength(job.result ?? ''), 0)
  if (consumed.length <= 50 && bytes <= 4 * 1024 * 1024) return
  consumed.sort((a, b) => a.touched - b.touched)
  while (consumed.length > 50 || bytes > 4 * 1024 * 1024) {
    const job = consumed.shift()!
    bytes -= job.buffer.length + Buffer.byteLength(job.result ?? '')
    ctx.records.delete(job.view.id)
  }
}

/** Persist one job lifecycle transition and record failure details without rejecting the commit. */
export const recordJobLifecycle = async (ctx: JobRegistryContext, job: JobRecord, producerReported: boolean): Promise<void> => {
  try {
    await ctx.options.record(jobView(job), job.cause, producerReported)
    if (jobTerminal(job.view.status)) job.saved = true
  } catch (error: unknown) {
    job.view.detail = `${job.view.detail ?? ''}; lifecycle was not saved: ${String(error)}`.slice(-2000)
    console.error('Job lifecycle save failed:', error)
  }
}

/** Queue completion delivery after persistence, skipping collected, killed or tearing-down jobs. */
export const notifyJob = (ctx: JobRegistryContext, job: JobRecord): void => {
  job.notices++
  job.notice = job.notice
    .then(async (): Promise<void> => {
      await job.persisted
      if (!jobTerminal(job.view.status) || job.collected || job.modelKilled || job.collectors || job.notified || job.cause === 'teardown' || ctx.state.closing || ctx.closingOwners.has(job.view.owner))
        return
      job.notified = true
      try {
        await ctx.options.notify(jobView(job))
      } catch (error: unknown) {
        job.view.detail = `${job.view.detail ?? ''}; completion delivery failed: ${String(error)}`.slice(-2000)
        console.error('Job completion delivery failed:', error)
      }
    })
    .finally(() => {
      job.notices--
      pruneJobs(ctx)
    })
}

/** Persist a terminal outcome, truncate retained output and wake all waiters. */
export const settleJob = async (ctx: JobRegistryContext, job: JobRecord, outcome: JobOutcome, producerReported: boolean): Promise<void> => {
  if (jobTerminal(job.view.status)) return
  const detail = [outcome.detail, ...(outcome.status === 'killed' ? [job.view.detail] : [])].filter(Boolean).join('; ').slice(0, 2000)
  job.view = {
    ...job.view,
    status: outcome.status,
    finishedAt: Date.now(),
    ...(detail ? { detail } : {}),
    ...(outcome.resourcesMayRemain ? { resourcesMayRemain: true } : {}),
  }
  job.cleanupConfirmed = producerReported && !outcome.resourcesMayRemain
  if (job.cleanupConfirmed) delete job.producer
  delete job.view.progress
  job.result = outcome.result && outcome.result.length > 16000 ? `${outcome.result.slice(0, 15980)}\n[result truncated]` : outcome.result
  trimJob(job, Math.max(16384, job.view.output.total - job.cursor))
  job.persisted = job.persisted.then(() => recordJobLifecycle(ctx, job, producerReported))
  await job.persisted
  job.waiters.forEach((resolve) => resolve())
  job.waiters.clear()
  job.resolve()
  notifyJob(ctx, job)
}

/** Read a bounded UTF-8 output slice without advancing the consumer cursor. */
export const readJobAt = (ctx: JobRegistryContext, job: JobRecord, from: number, limit = 262144): JobOutput => {
  job.authorizeRead?.()
  job.touched = ++ctx.state.access
  if (!Number.isSafeInteger(from) || from < 0 || from > job.view.output.total || !Number.isSafeInteger(limit) || limit < 1 || limit > 262144) throw new Error('Invalid Job output offset or limit')
  let start = Math.max(from, job.view.output.earliest) - job.view.output.earliest
  while (start < job.buffer.length && (job.buffer[start]! & 0xc0) === 0x80) start++
  let end = Math.min(job.buffer.length, start + limit)
  while (end > start && end < job.buffer.length && (job.buffer[end]! & 0xc0) === 0x80) end--
  return {
    job: jobView(job),
    text: job.buffer.subarray(start, end).toString('utf8'),
    from: start + job.view.output.earliest,
    next: end + job.view.output.earliest,
    lossy: from < job.view.output.earliest,
  }
}

/** Read output from the consumer cursor and deliver any terminal result exactly once. */
export const readJob = (ctx: JobRegistryContext, job: JobRecord): JobOutput => {
  const output = readJobAt(ctx, job, job.cursor)
  job.cursor = output.next
  if (jobTerminal(job.view.status)) {
    job.collected = job.cursor === job.view.output.total
    if (!job.resultDelivered && job.result !== undefined) {
      output.result = job.result
      job.resultDelivered = true
    }
    if (job.collected) trimJob(job, 16384)
    pruneJobs(ctx)
  }
  return output
}

/** Wait for a job to settle with a bounded timeout and optional caller abort signal. */
export const waitForJobRecord = async (ctx: JobRegistryContext, id: string, owner: string, timeoutMs: number, signal?: AbortSignal): Promise<JobView> => {
  const job = expectJob(ctx, id, owner)
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 600000) throw new Error('Invalid Job wait timeout')
  if (!jobTerminal(job.view.status)) {
    signal?.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const cleanup = (): void => {
        clearTimeout(timer)
        job.waiters.delete(finish)
        signal?.removeEventListener('abort', abort)
      }
      const finish = (): void => {
        cleanup()
        resolve()
      }
      const abort = (): void => {
        cleanup()
        reject(signal?.reason ?? new Error('Job wait aborted'))
      }
      const timer = setTimeout(finish, timeoutMs)
      job.waiters.add(finish)
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) abort()
    })
  }
  return jobView(job)
}

/** Request cancellation of a running job once, recording teardown cause and failure cleanup state. */
export const cancelJobRecord = async (ctx: JobRegistryContext, job: JobRecord, reason: string, by: 'model' | 'user' | 'teardown'): Promise<'requested' | 'already-finished'> => {
  if (jobTerminal(job.view.status)) return 'already-finished'
  if (!job.producer) throw new Error('Job producer has not registered its lifecycle handles')
  if (by === 'model') job.modelKilled = true
  if (by === 'teardown') job.cause = 'teardown'
  else if (job.cause !== 'teardown') job.cause = 'cancel'
  job.view.status = 'stopping'
  job.view.detail = reason.slice(0, 300)
  if (!job.cancelWork) {
    try {
      const cancelled = job.producer.cancel(reason)
      job.abort.abort(new Error(reason))
      job.cancelWork = Promise.resolve(cancelled).catch(async (error: unknown): Promise<void> => {
        await settleJob(ctx, job, { status: 'failed', detail: `cancel failed; resources may remain: ${String(error)}`, resourcesMayRemain: true }, false)
      })
    } catch (error: unknown) {
      await settleJob(ctx, job, { status: 'failed', detail: `cancel threw; resources may remain: ${String(error)}`, resourcesMayRemain: true }, false)
    }
  }
  return 'requested'
}

/** Tear down all jobs for one owner, or every job for the whole registry, and prune confirmed cleanups. */
export const disposeJobs = async (ctx: JobRegistryContext, owner?: string): Promise<void> => {
  if (owner) ctx.closingOwners.add(owner)
  else ctx.state.closing = true
  const jobs = [...ctx.records.values()].filter((job) => !owner || job.view.owner === owner)
  await Promise.all(
    jobs.map(async (job): Promise<void> => {
      await cancelJobRecord(ctx, job, 'owner teardown', 'teardown')
      await job.cancelWork
      await job.settled
      await job.notice
      if (job.cleanupConfirmed && job.saved) ctx.records.delete(job.view.id)
    }),
  )
}
