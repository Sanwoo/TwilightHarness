import { randomUUID } from 'node:crypto'
import type { JobView, JobOutput, JobSource, JobHistory } from '@workspace/shared'
import { jobTerminal, JobViewSchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'

export interface JobOutcome {
  status: 'completed' | 'killed' | 'failed'
  detail?: string
  result?: string
  resourcesMayRemain?: boolean
}
export interface JobHandle {
  id: string
  signal: AbortSignal
  append: (text: string) => void
  progress: (line: string) => void
}
export interface JobProducer {
  /** Must request real cleanup; result settles only after the producer's resources drain. */
  cancel: (reason: string) => void | Promise<void>
  result: Promise<JobOutcome>
}
export interface JobSpec {
  owner: string
  kind: string
  label: string
  source: JobSource
  delivery?: 'wakeup' | 'quiet'
  authorizeRead?: () => void
  run: (handle: JobHandle) => JobProducer
}
interface JobRecord {
  authorizeRead?: () => void
  view: JobView
  buffer: Buffer
  cursor: number
  result?: string
  resultDelivered: boolean
  collected: boolean
  cleanupConfirmed: boolean
  saved: boolean
  touched: number
  notices: number
  modelKilled: boolean
  cause: JobHistory['cause']
  producer?: JobProducer
  abort: AbortController
  waiters: Set<() => void>
  collectors: number
  settled: Promise<void>
  resolve: () => void
  persisted: Promise<void>
  notice: Promise<void>
  notified: boolean
  cancelWork?: Promise<void>
}
export interface JobRegistry {
  attachOwner: (owner: string) => void
  start: (spec: JobSpec) => string
  register: (spec: JobSpec) => string
  list: (owner?: string) => JobView[]
  get: (id: string, owner: string) => JobView
  read: (id: string, owner: string) => JobOutput
  readAt: (id: string, owner: string, from: number, limit?: number) => JobOutput
  wait: (id: string, owner: string, timeoutMs: number, signal?: AbortSignal) => Promise<JobView>
  collect: (id: string, owner: string, options: { wait?: boolean; timeoutMs?: number; signal: AbortSignal; steer?: AbortSignal }) => Promise<JobOutput>
  cancel: (id: string, owner: string, reason: string, by?: 'model' | 'user') => Promise<'requested' | 'already-finished'>
  disposeOwner: (owner: string) => Promise<void>
  close: () => Promise<void>
  flush: () => Promise<void>
}

/** A main-owned registry. Terminal records are facts, never proof of cleanup when a producer broke its contract. */
export const createJobRegistry = (options: {
  record: (job: JobView, cause: JobHistory['cause'], producerReported: boolean) => Promise<void>
  notify: (job: JobView) => Promise<void>
  withdraw: (job: JobView) => Promise<void>
}): JobRegistry => {
  const records = new Map<string, JobRecord>()
  const closingOwners = new Set<string>()
  let closing = false
  let access = 0
  const view = (job: JobRecord): JobView => structuredClone(job.view)
  const expect = (id: string, owner: string): JobRecord => {
    const job = records.get(id)
    if (!job || job.view.owner !== owner) throw new Error('Job is unavailable to this owner')
    return job
  }
  const trim = (job: JobRecord, bytes: number): void => {
    if (job.buffer.length <= bytes) return
    let start = job.buffer.length - bytes
    while (start < job.buffer.length && (job.buffer[start]! & 0xc0) === 0x80) start++
    job.buffer = Buffer.from(job.buffer.subarray(start))
    job.view.output.earliest = job.view.output.total - job.buffer.length
  }
  const prune = (): void => {
    const consumed = [...records.values()]
      .filter(
        (job) =>
          jobTerminal(job.view.status) &&
          job.cleanupConfirmed &&
          job.saved &&
          !job.collectors &&
          !job.notices &&
          job.cursor === job.view.output.total &&
          (job.result === undefined || job.resultDelivered),
      )
      .sort((a, b) => a.touched - b.touched)
    let bytes = consumed.reduce((sum, job) => sum + job.buffer.length + Buffer.byteLength(job.result ?? ''), 0)
    while (consumed.length > 50 || bytes > 4 * 1024 * 1024) {
      const job = consumed.shift()!
      bytes -= job.buffer.length + Buffer.byteLength(job.result ?? '')
      records.delete(job.view.id)
    }
  }
  const record = async (job: JobRecord, producerReported: boolean): Promise<void> => {
    try {
      await options.record(view(job), job.cause, producerReported)
      if (jobTerminal(job.view.status)) job.saved = true
    } catch (error: unknown) {
      job.view.detail = `${job.view.detail ?? ''}; lifecycle was not saved: ${String(error)}`.slice(-2000)
      console.error('Job lifecycle save failed:', error)
    }
  }
  const notify = (job: JobRecord): void => {
    job.notices++
    job.notice = job.notice
      .then(async (): Promise<void> => {
        await job.persisted
        if (!jobTerminal(job.view.status) || job.collected || job.modelKilled || job.collectors || job.notified || job.cause === 'teardown' || closing || closingOwners.has(job.view.owner)) return
        job.notified = true
        try {
          await options.notify(view(job))
        } catch (error: unknown) {
          job.view.detail = `${job.view.detail ?? ''}; completion delivery failed: ${String(error)}`.slice(-2000)
          console.error('Job completion delivery failed:', error)
        }
      })
      .finally(() => {
        job.notices--
        prune()
      })
  }
  const settle = async (job: JobRecord, outcome: JobOutcome, producerReported: boolean): Promise<void> => {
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
    trim(job, Math.max(16384, job.view.output.total - job.cursor))
    job.persisted = job.persisted.then(() => record(job, producerReported))
    await job.persisted
    job.waiters.forEach((resolve) => resolve())
    job.waiters.clear()
    job.resolve()
    notify(job)
  }
  const readAt = (job: JobRecord, from: number, limit = 262144): JobOutput => {
    job.authorizeRead?.()
    job.touched = ++access
    if (!Number.isSafeInteger(from) || from < 0 || from > job.view.output.total || !Number.isSafeInteger(limit) || limit < 1 || limit > 262144) throw new Error('Invalid Job output offset or limit')
    let start = Math.max(from, job.view.output.earliest) - job.view.output.earliest
    while (start < job.buffer.length && (job.buffer[start]! & 0xc0) === 0x80) start++
    let end = Math.min(job.buffer.length, start + limit)
    while (end > start && end < job.buffer.length && (job.buffer[end]! & 0xc0) === 0x80) end--
    return {
      job: view(job),
      text: job.buffer.subarray(start, end).toString('utf8'),
      from: start + job.view.output.earliest,
      next: end + job.view.output.earliest,
      lossy: from < job.view.output.earliest,
    }
  }
  const read = (job: JobRecord): JobOutput => {
    const output = readAt(job, job.cursor)
    job.cursor = output.next
    if (jobTerminal(job.view.status)) {
      job.collected = job.cursor === job.view.output.total
      if (!job.resultDelivered && job.result !== undefined) {
        output.result = job.result
        job.resultDelivered = true
      }
      if (job.collected) trim(job, 16384)
      prune()
    }
    return output
  }
  const wait: JobRegistry['wait'] = async (id, owner, timeoutMs, signal) => {
    const job = expect(id, owner)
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
    return view(job)
  }
  const cancelRecord = async (job: JobRecord, reason: string, by: 'model' | 'user' | 'teardown'): Promise<'requested' | 'already-finished'> => {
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
          await settle(job, { status: 'failed', detail: `cancel failed; resources may remain: ${String(error)}`, resourcesMayRemain: true }, false)
        })
      } catch (error: unknown) {
        await settle(job, { status: 'failed', detail: `cancel threw; resources may remain: ${String(error)}`, resourcesMayRemain: true }, false)
      }
    }
    return 'requested'
  }
  const dispose = async (owner?: string): Promise<void> => {
    if (owner) closingOwners.add(owner)
    else closing = true
    const jobs = [...records.values()].filter((job) => !owner || job.view.owner === owner)
    await Promise.all(
      jobs.map(async (job): Promise<void> => {
        await cancelRecord(job, 'owner teardown', 'teardown')
        await job.cancelWork
        await job.settled
        await job.notice
        if (job.cleanupConfirmed && job.saved) records.delete(job.view.id)
      }),
    )
  }
  const start = (spec: JobSpec): string => {
    if (closing || closingOwners.has(spec.owner)) throw new Error('Job owner is closing')
    if ([...records.values()].filter((job) => job.view.owner === spec.owner && !jobTerminal(job.view.status)).length >= 10)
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
    const job: JobRecord = {
      authorizeRead: spec.authorizeRead,
      view: initial,
      buffer: Buffer.alloc(0),
      cursor: 0,
      resultDelivered: false,
      collected: false,
      cleanupConfirmed: false,
      saved: false,
      touched: ++access,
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
    }
    const handle: JobHandle = {
      id,
      signal: abort.signal,
      append: (text): void => {
        if (jobTerminal(job.view.status) || !text) return
        const bytes = Buffer.from(text)
        job.buffer = Buffer.concat([job.buffer, bytes])
        job.view.output.total += bytes.length
        trim(job, 262144)
      },
      progress: (line): void => {
        if (!jobTerminal(job.view.status)) job.view.progress = line.slice(0, 1000)
      },
    }
    // run must return the real cancellation/result handles synchronously.
    records.set(id, job)
    try {
      job.producer = spec.run(handle)
    } catch (error: unknown) {
      records.delete(id)
      throw error
    }
    job.persisted = record(job, false)
    const registered = job
    void job.producer.result.then(
      (outcome) => settle(registered, outcome, true),
      (error: unknown) => settle(registered, { status: 'failed', detail: `producer rejected; cleanup unconfirmed: ${String(error)}`, resourcesMayRemain: true }, false),
    )
    return id
  }
  return {
    attachOwner: (owner): void => {
      closingOwners.delete(owner)
    },
    start,
    register: start,
    list: (owner) => [...records.values()].filter((job) => !owner || job.view.owner === owner).map(view),
    get: (id, owner) => view(expect(id, owner)),
    read: (id, owner) => read(expect(id, owner)),
    readAt: (id, owner, from, limit) => readAt(expect(id, owner), from, limit),
    wait: async (id, owner, timeoutMs, signal) => {
      const job = expect(id, owner)
      job.collectors++
      try {
        const result = await wait(id, owner, timeoutMs, signal)
        if (jobTerminal(result.status)) job.collected = true
        return result
      } finally {
        job.collectors--
        notify(job)
      }
    },
    collect: async (id, owner, input) => {
      const job = expect(id, owner)
      job.collectors++
      let released = false
      try {
        if (input.wait) {
          try {
            await wait(id, owner, input.timeoutMs ?? 30000, AbortSignal.any([input.signal, ...(input.steer ? [input.steer] : [])]))
          } catch (error: unknown) {
            if (input.signal.aborted || !input.steer?.aborted) throw error
            released = true
          }
        }
        input.signal.throwIfAborted()
        await job.notice
        const output = read(job)
        if (job.notified) await options.withdraw(view(job))
        return { ...output, ...(released ? { releasedBy: 'user steered' as const } : {}) }
      } finally {
        job.collectors--
        notify(job)
      }
    },
    cancel: (id, owner, reason, by = 'user') => cancelRecord(expect(id, owner), reason, by),
    disposeOwner: (owner) => dispose(owner),
    close: () => dispose(),
    flush: async () => {
      await Promise.all(
        [...records.values()].map(async (job): Promise<void> => {
          await job.persisted
          await job.notice
        }),
      )
    },
  }
}
