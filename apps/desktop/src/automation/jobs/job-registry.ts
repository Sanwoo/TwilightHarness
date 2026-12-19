/**
 * Module: automation/jobs/job-registry
 * Responsibility: main-owned background job admission, registry API and lifecycle wiring.
 * Boundary: owns admission and delegates record bookkeeping/access to job-records over explicit context.
 */
import { randomUUID } from 'node:crypto'
import { type JobView, type JobOutput, jobTerminal, JobViewSchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import {
  cancelJobRecord,
  createJobRegistryContext,
  disposeJobs,
  expectJob,
  jobView,
  notifyJob,
  readJob,
  readJobAt,
  recordJobLifecycle,
  settleJob,
  trimJob,
  waitForJobRecord,
  type JobRegistryContext,
} from './job-records.ts'
import type { JobHandle, JobRecord, JobRegistry, JobRegistryOptions, JobSpec } from './job-types.ts'

export type { JobHandle, JobOutcome, JobProducer, JobRegistry } from './job-types.ts'

const createJobRecord = (id: string, spec: JobSpec, initial: JobView, abort: AbortController, settled: Promise<void>, resolve: () => void, touched: number): JobRecord => ({
  authorizeRead: spec.authorizeRead,
  view: initial,
  buffer: Buffer.alloc(0),
  cursor: 0,
  resultDelivered: false,
  collected: false,
  cleanupConfirmed: false,
  saved: false,
  touched,
  notices: 0,
  modelKilled: false,
  cause: 'producer',
  abort,
  waiters: new Set(),
  collectors: 0,
  settled,
  resolve,
  persisted: Promise.resolve(),
  notice: Promise.resolve(),
  notified: false,
})

const createJobHandle = (job: JobRecord, id: string, abort: AbortController): JobHandle => ({
  id,
  signal: abort.signal,
  append: (text): void => {
    if (jobTerminal(job.view.status) || !text) return
    const bytes = Buffer.from(text)
    job.buffer = Buffer.concat([job.buffer, bytes])
    job.view.output.total += bytes.length
    trimJob(job, 262144)
  },
  progress: (line): void => {
    if (!jobTerminal(job.view.status)) job.view.progress = line.slice(0, 1000)
  },
})

const startJob = (ctx: JobRegistryContext, spec: JobSpec): string => {
  if (ctx.state.closing || ctx.closingOwners.has(spec.owner)) throw new Error('Job owner is closing')
  if ([...ctx.records.values()].filter((job) => job.view.owner === spec.owner && !jobTerminal(job.view.status)).length >= 10)
    throw new Error('Background Job limit reached (10); cancel or collect unneeded work and wait for settlement')
  const id = randomUUID()
  const initial = parseDto(JobViewSchema, {
    id,
    owner: spec.owner,
    kind: spec.kind,
    label: spec.label,
    source: spec.source,
    delivery: spec.delivery ?? 'wakeup',
    status: 'running',
    startedAt: Date.now(),
    output: { total: 0, earliest: 0 },
  })
  const abort = new AbortController()
  const { promise: settled, resolve } = Promise.withResolvers<void>()
  // Register before invoking the starter, so synchronous output and concurrent starts share the same admission boundary.
  const job = createJobRecord(id, spec, initial, abort, settled, resolve, ++ctx.state.access)
  const handle = createJobHandle(job, id, abort)
  // run must return the real cancellation/result handles synchronously.
  ctx.records.set(id, job)
  try {
    job.producer = spec.run(handle)
  } catch (error: unknown) {
    ctx.records.delete(id)
    throw error
  }
  job.persisted = recordJobLifecycle(ctx, job, false)
  const registered = job
  void job.producer.result.then(
    (outcome) => settleJob(ctx, registered, outcome, true),
    (error: unknown) => settleJob(ctx, registered, { status: 'failed', detail: `producer rejected; cleanup unconfirmed: ${String(error)}`, resourcesMayRemain: true }, false),
  )
  return id
}

const waitViaRegistry = async (ctx: JobRegistryContext, id: string, owner: string, timeoutMs: number, signal?: AbortSignal): Promise<JobView> => {
  const job = expectJob(ctx, id, owner)
  job.collectors++
  try {
    const result = await waitForJobRecord(ctx, id, owner, timeoutMs, signal)
    if (jobTerminal(result.status)) job.collected = true
    return result
  } finally {
    job.collectors--
    notifyJob(ctx, job)
  }
}

const collectViaRegistry = async (
  ctx: JobRegistryContext,
  id: string,
  owner: string,
  input: { wait?: boolean | undefined; timeoutMs?: number | undefined; signal: AbortSignal; steer?: AbortSignal | undefined },
): Promise<JobOutput> => {
  const job = expectJob(ctx, id, owner)
  job.collectors++
  let released = false
  try {
    if (input.wait) {
      try {
        await waitForJobRecord(ctx, id, owner, input.timeoutMs ?? 30000, AbortSignal.any([input.signal, ...(input.steer ? [input.steer] : [])]))
      } catch (error: unknown) {
        if (input.signal.aborted || !input.steer?.aborted) throw error
        released = true
      }
    }
    input.signal.throwIfAborted()
    await job.notice
    const output = readJob(ctx, job)
    if (job.notified) await ctx.options.withdraw(jobView(job))
    return { ...output, ...(released ? { releasedBy: 'user steered' as const } : {}) }
  } finally {
    job.collectors--
    notifyJob(ctx, job)
  }
}

const createJobRegistryApi = (ctx: JobRegistryContext): JobRegistry => ({
  attachOwner: (owner): void => {
    ctx.closingOwners.delete(owner)
  },
  start: (spec) => startJob(ctx, spec),
  register: (spec) => startJob(ctx, spec),
  list: (owner) => [...ctx.records.values()].filter((job) => !owner || job.view.owner === owner).map(jobView),
  get: (id, owner) => jobView(expectJob(ctx, id, owner)),
  read: (id, owner) => readJob(ctx, expectJob(ctx, id, owner)),
  readAt: (id, owner, from, limit) => readJobAt(ctx, expectJob(ctx, id, owner), from, limit),
  wait: (id, owner, timeoutMs, signal) => waitViaRegistry(ctx, id, owner, timeoutMs, signal),
  collect: (id, owner, input) => collectViaRegistry(ctx, id, owner, input),
  cancel: (id, owner, reason, by = 'user') => cancelJobRecord(ctx, expectJob(ctx, id, owner), reason, by),
  disposeOwner: (owner) => disposeJobs(ctx, owner),
  close: () => disposeJobs(ctx),
  flush: async () => {
    await Promise.all(
      [...ctx.records.values()].map(async (job): Promise<void> => {
        await job.persisted
        await job.notice
      }),
    )
  },
})

/** A main-owned registry. Terminal records are facts, never proof of cleanup when a producer broke its contract. */
export const createJobRegistry = (options: JobRegistryOptions): JobRegistry => {
  const ctx = createJobRegistryContext(options)
  return createJobRegistryApi(ctx)
}
