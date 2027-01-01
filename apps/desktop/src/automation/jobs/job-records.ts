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

const ESC_BYTE = 0x1b
const BEL_BYTE = 0x07
const BACKSLASH_BYTE = 0x5c
const C1_LEAD = 0xc2
const ST_C1 = 0x9c

const isC1StarterByte = (byte: number | undefined): boolean => byte === 0x90 || byte === 0x98 || byte === 0x9b || byte === 0x9d || byte === 0x9e || byte === 0x9f

/** Parser state for bytes dropped with their control sequence opener and still awaiting a terminator/final byte. */
export type JobControlScan = { mode: 'esc' | 'intermediate' | 'csi' } | { mode: 'string'; allowBel: boolean; pendingEsc: boolean }

const hiddenControlScans = new WeakMap<JobRecord, JobControlScan>()

const scanCsiBytes = (buffer: Buffer, start: number): number => {
  let index = start
  while (index < buffer.length) {
    const byte = buffer[index]!
    if (byte >= 0x20 && byte <= 0x3f) {
      index += 1
      continue
    }
    if (byte >= 0x40 && byte <= 0x7e) return index + 1
    return index
  }
  return buffer.length
}

const scanControlStringBytes = (buffer: Buffer, start: number, allowBel: boolean): number => {
  let index = start
  while (index < buffer.length) {
    const byte = buffer[index]!
    if (allowBel && byte === BEL_BYTE) return index + 1
    if (byte === ESC_BYTE && buffer[index + 1] === BACKSLASH_BYTE) return index + 2
    if (byte === C1_LEAD && buffer[index + 1] === ST_C1) return index + 2
    index += 1
  }
  return buffer.length
}

/** Consume continuation bytes while a dropped control sequence remains open; returns the first byte safe to expose. */
export const scanHiddenControl = (initial: JobControlScan, buffer: Buffer, start = 0): { state: JobControlScan | null; index: number } => {
  let state: JobControlScan = initial
  let index = start
  while (index < buffer.length) {
    const byte = buffer[index]!
    if (state.mode === 'string') {
      if (state.pendingEsc) {
        state = { mode: 'string', allowBel: state.allowBel, pendingEsc: false }
        if (byte === BACKSLASH_BYTE) return { state: null, index: index + 1 }
      }
      if (state.allowBel && byte === BEL_BYTE) return { state: null, index: index + 1 }
      if (byte === C1_LEAD && buffer[index + 1] === ST_C1) return { state: null, index: index + 2 }
      if (byte === ESC_BYTE) {
        if (index + 1 >= buffer.length) return { state: { mode: 'string', allowBel: state.allowBel, pendingEsc: true }, index: buffer.length }
        if (buffer[index + 1] === BACKSLASH_BYTE) return { state: null, index: index + 2 }
      }
      index += 1
      continue
    }
    if (state.mode === 'csi') {
      if (byte >= 0x20 && byte <= 0x3f) {
        index += 1
        continue
      }
      if (byte >= 0x40 && byte <= 0x7e) return { state: null, index: index + 1 }
      return { state: null, index }
    }
    if (state.mode === 'esc') {
      if (byte === 0x5b) {
        state = { mode: 'csi' }
        index += 1
        continue
      }
      if (byte === 0x5d) {
        state = { mode: 'string', allowBel: true, pendingEsc: false }
        index += 1
        continue
      }
      if (byte === 0x50 || byte === 0x58 || byte === 0x5e || byte === 0x5f) {
        state = { mode: 'string', allowBel: false, pendingEsc: false }
        index += 1
        continue
      }
      if (byte >= 0x30 && byte <= 0x7e) return { state: null, index: index + 1 }
      if (byte < 0x20 || byte > 0x2f) return { state: null, index }
    }
    if (byte >= 0x20 && byte <= 0x2f) {
      state = { mode: 'intermediate' }
      index += 1
      continue
    }
    if (byte >= 0x30 && byte <= 0x7e) return { state: null, index: index + 1 }
    return { state: null, index }
  }
  return { state, index: buffer.length }
}

const jobControlStateAtEnd = (buffer: Buffer): JobControlScan | null => {
  let state: JobControlScan | null = null
  let index = 0
  while (index < buffer.length) {
    if (state) {
      const scanned = scanHiddenControl(state, buffer, index)
      if (scanned.state) return scanned.state
      state = null
      index = scanned.index
      continue
    }
    const byte = buffer[index]!
    if (byte === ESC_BYTE) {
      const next = buffer[index + 1]
      if (next === undefined) return { mode: 'esc' }
      if (next === 0x5b) {
        state = { mode: 'csi' }
        index += 2
        continue
      }
      if (next === 0x5d) {
        state = { mode: 'string', allowBel: true, pendingEsc: false }
        index += 2
        continue
      }
      if (next === 0x50 || next === 0x58 || next === 0x5e || next === 0x5f) {
        state = { mode: 'string', allowBel: false, pendingEsc: false }
        index += 2
        continue
      }
      state = { mode: 'esc' }
      index += 1
      continue
    }
    if (byte === C1_LEAD && isC1StarterByte(buffer[index + 1])) {
      state = buffer[index + 1] === 0x9b ? { mode: 'csi' } : { mode: 'string', allowBel: buffer[index + 1] === 0x9d, pendingEsc: false }
      index += 2
      continue
    }
    index += 1
  }
  return state
}

const scanEscapeBytes = (buffer: Buffer, start: number): number => {
  let index = start + 1
  while (index < buffer.length && buffer[index]! >= 0x20 && buffer[index]! <= 0x2f) index += 1
  if (index < buffer.length && buffer[index]! >= 0x30 && buffer[index]! <= 0x7e) return index + 1
  if (index >= buffer.length) return buffer.length
  return index
}

const scanAnsiSequence = (buffer: Buffer, index: number): number => {
  const first = buffer[index]!
  if (first === ESC_BYTE) {
    const next = buffer[index + 1]
    if (next === undefined) return buffer.length
    if (next === 0x5b) return scanCsiBytes(buffer, index + 2)
    if (next === 0x5d) return scanControlStringBytes(buffer, index + 2, true)
    if (next === 0x50 || next === 0x58 || next === 0x5e || next === 0x5f) return scanControlStringBytes(buffer, index + 2, false)
    return scanEscapeBytes(buffer, index)
  }
  const c1 = buffer[index + 1]!
  if (c1 === 0x9b) return scanCsiBytes(buffer, index + 2)
  if (c1 === 0x9d) return scanControlStringBytes(buffer, index + 2, true)
  if (c1 === 0x90 || c1 === 0x98 || c1 === 0x9e || c1 === 0x9f) return scanControlStringBytes(buffer, index + 2, false)
  return index + 2
}

const isAnsiSequenceStart = (buffer: Buffer, index: number): boolean => {
  const byte = buffer[index]
  if (byte === ESC_BYTE) return true
  return byte === C1_LEAD && isC1StarterByte(buffer[index + 1])
}

/** Find the next boundary at or after a requested offset that starts neither inside a control sequence nor a UTF-8 code point. */
const safeOutputStart = (buffer: Buffer, target: number): number => {
  if (target <= 0) return 0
  if (target >= buffer.length) return buffer.length
  let index = 0
  while (index < target) {
    if (buffer[index] === ESC_BYTE) {
      const end = scanAnsiSequence(buffer, index)
      if (end > target) return Math.min(end, buffer.length)
      index = end
      continue
    }
    if (buffer[index] === C1_LEAD) {
      if (isC1StarterByte(buffer[index + 1])) {
        const end = scanAnsiSequence(buffer, index)
        if (end > target) return Math.min(end, buffer.length)
        index = end
        continue
      }
      index += 2
      continue
    }
    index += 1
  }
  let start = target
  while (start < buffer.length && (buffer[start]! & 0xc0) === 0x80) start += 1
  return start
}

const utf8Width = (byte: number): number => (byte < 0x80 ? 1 : (byte & 0xe0) === 0xc0 ? 2 : (byte & 0xf0) === 0xe0 ? 3 : (byte & 0xf8) === 0xf0 ? 4 : 1)

/** Choose a bounded page whose edges stay outside UTF-8 code points and ANSI control sequences. */
const pageBounds = (buffer: Buffer, requestedStart: number, limit: number): { start: number; end: number } => {
  let start = safeOutputStart(buffer, requestedStart)
  while (start < buffer.length) {
    const limitEnd = Math.min(buffer.length, start + limit)
    let index = start
    let skipped = false
    while (index < limitEnd) {
      if (isAnsiSequenceStart(buffer, index)) {
        const sequenceEnd = scanAnsiSequence(buffer, index)
        if (sequenceEnd <= limitEnd) {
          index = sequenceEnd
          continue
        }
        if (index === start) {
          start = Math.min(sequenceEnd, buffer.length)
          skipped = true
          break
        }
        return { start, end: index }
      }
      const width = utf8Width(buffer[index]!)
      if (index + width <= limitEnd) {
        index += width
        continue
      }
      if (index === start) return { start, end: Math.min(buffer.length, index + width) }
      return { start, end: index }
    }
    if (skipped) continue
    return { start, end: limitEnd }
  }
  return { start, end: start }
}

/** Trim retained output bytes at safe UTF-8/ANSI boundaries and preserve earliest offset metadata. */
export const trimJob = (job: JobRecord, bytes: number): void => {
  if (job.buffer.length <= bytes) return
  const start = safeOutputStart(job.buffer, job.buffer.length - bytes)
  if (start >= job.buffer.length) {
    const state = jobControlStateAtEnd(job.buffer)
    job.buffer = Buffer.alloc(0)
    job.view.output.earliest = job.view.output.total
    if (state) hiddenControlScans.set(job, state)
    else hiddenControlScans.delete(job)
    return
  }
  job.buffer = Buffer.from(job.buffer.subarray(start))
  job.view.output.earliest = job.view.output.total - job.buffer.length
}

/** Append producer output while hiding continuation bytes of a control sequence whose opener was trimmed away. */
export const appendJobOutput = (job: JobRecord, text: string): void => {
  if (jobTerminal(job.view.status) || !text) return
  const bytes = Buffer.from(text)
  job.view.output.total += bytes.length
  const hidden = hiddenControlScans.get(job)
  if (hidden) {
    const scanned = scanHiddenControl(hidden, bytes)
    if (scanned.state) {
      hiddenControlScans.set(job, scanned.state)
      job.view.output.earliest = job.view.output.total
      return
    }
    hiddenControlScans.delete(job)
    job.buffer = Buffer.concat([job.buffer, bytes.subarray(scanned.index)])
  } else {
    job.buffer = Buffer.concat([job.buffer, bytes])
  }
  job.view.output.earliest = job.view.output.total - job.buffer.length
  trimJob(job, 262144)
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
  const requestedStart = Math.max(from, job.view.output.earliest) - job.view.output.earliest
  const { start, end } = pageBounds(job.buffer, requestedStart, limit)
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
