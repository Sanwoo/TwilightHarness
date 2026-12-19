/**
 * Module: automation/jobs/job-types
 * Responsibility: shared job registry contracts and internal record state types.
 * Boundary: type declarations only; no runtime behavior.
 */
import { type JobView, type JobOutput, type JobSource, type JobHistory } from '@workspace/shared/capabilities'

/** Terminal or cancellation outcome reported by a background job producer. */
export interface JobOutcome {
  status: 'completed' | 'killed' | 'failed'
  detail?: string | undefined
  result?: string
  resourcesMayRemain?: boolean
}
/** Live control handle passed to a background job producer. */
export interface JobHandle {
  id: string
  signal: AbortSignal
  append: (text: string) => void
  progress: (line: string) => void
}
/** Producer-owned cancellation and settlement contract. */
export interface JobProducer {
  /** Must request real cleanup; result settles only after the producer's resources drain. */
  cancel: (reason: string) => void | Promise<void>
  result: Promise<JobOutcome>
}
/** Inputs required to admit a background job. */
export interface JobSpec {
  owner: string
  kind: string
  label: string
  source: JobSource
  delivery?: 'wakeup' | 'quiet'
  authorizeRead?: () => void
  run: (handle: JobHandle) => JobProducer
}
/** Main-process job registry exposed to owners and the host. */
export interface JobRegistry {
  attachOwner: (owner: string) => void
  start: (spec: JobSpec) => string
  register: (spec: JobSpec) => string
  list: (owner?: string) => JobView[]
  get: (id: string, owner: string) => JobView
  read: (id: string, owner: string) => JobOutput
  readAt: (id: string, owner: string, from: number, limit?: number) => JobOutput
  wait: (id: string, owner: string, timeoutMs: number, signal?: AbortSignal) => Promise<JobView>
  collect: (id: string, owner: string, options: { wait?: boolean | undefined; timeoutMs?: number | undefined; signal: AbortSignal; steer?: AbortSignal }) => Promise<JobOutput>
  cancel: (id: string, owner: string, reason: string, by?: 'model' | 'user') => Promise<'requested' | 'already-finished'>
  disposeOwner: (owner: string) => Promise<void>
  close: () => Promise<void>
  flush: () => Promise<void>
}
/** Callbacks used by the registry to persist and deliver job lifecycle updates. */
export interface JobRegistryOptions {
  record: (job: JobView, cause: JobHistory['cause'], producerReported: boolean) => Promise<void>
  notify: (job: JobView) => Promise<void>
  withdraw: (job: JobView) => Promise<void>
}
/** Internal mutable bookkeeping for one admitted background job. */
export interface JobRecord {
  authorizeRead?: (() => void) | undefined
  view: JobView
  buffer: Buffer
  cursor: number
  result?: string | undefined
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
