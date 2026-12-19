/**
 * Module: resources/workspace/workspace-changes-types
 * Responsibility: shared types, lookup helpers and expiry copy for workspace turn change records.
 * Boundary: pure type/value helpers only; no filesystem or lifecycle side effects.
 */
import type { WorkspaceChangedFile, WorkspaceChangesSummary, WorkspaceFileDiff } from '@workspace/shared/resources'
import type { ConversationResources, ExecutionResources, TaskApi, WorkspaceResources } from '../../kernel/contracts/profile.ts'
import type { RequestLifecycleContext } from '../../execution/agent/pi-lifecycle.ts'
import type { ChangeBlob, ChangeTree, WorkspaceChangesGit } from './workspace-changes-git.ts'

/** Bounded content capture result for one workspace path. */
export type Capture = { kind: 'absent' } | { kind: 'file'; file: string; bytes: number; binary: boolean } | { kind: 'oversized'; bytes: number } | { kind: 'unavailable'; reason: string }

/** Comparison side captured from disk or a Git blob. */
export type Side = Capture | { kind: 'git'; blob: ChangeBlob; git: WorkspaceChangesGit }

/** One changed path with both sides and optional Git diff metadata. */
export interface Comparison {
  absolute: string
  file: WorkspaceChangedFile
  before: Side
  after: Side
  git?: { repository: WorkspaceChangesGit; before: ChangeTree; after: ChangeTree; path: string }
}

/** Turn-scoped baseline, capture map and reason accumulated by lifecycle observers. */
export interface Turn {
  input: RequestLifecycleContext
  cwd: string | null
  directory: Promise<string>
  baseline?: { git: WorkspaceChangesGit; tree: ChangeTree }
  reason: string
  captures: Map<string, Promise<Capture>>
}

/** Recorded change summary and comparison rows retained for one session turn. */
export interface WorkspaceChangeRecord {
  taskId: string
  summary: WorkspaceChangesSummary
  comparisons: Comparison[]
}

/** Per-consumer handle over turn change summaries and diffs with explicit disposal. */
export interface WorkspaceChanges {
  summary: (sessionId: string, turnId: string) => WorkspaceChangesSummary | undefined
  diff: (sessionId: string, turnId: string, index: number, signal: AbortSignal) => Promise<WorkspaceFileDiff | undefined>
  disposeSession: (sessionId: string) => Promise<void>
  dispose: () => Promise<void>
}

/** Mutable per-instance state for turn baselines, comparisons and pending captures. */
export interface WorkspaceChangesContext {
  resources: WorkspaceChangeResources
  turns: Map<string, Turn>
  records: Map<string, WorkspaceChangeRecord>
  sessions: Map<string, { directory: Promise<string>; lifetime: AbortController }>
  pending: Set<Promise<void>>
  temporaryRoots: string[]
  disposed: boolean
}

/** Narrow resource facets needed to observe and persist turn workspace changes. */
export type WorkspaceChangeResources = Pick<ExecutionResources, 'lifecycle'> &
  Pick<TaskApi, 'readTask' | 'updateTask'> &
  Pick<ConversationResources, 'sessionHeader'> &
  Pick<WorkspaceResources, 'workspace'>

/** Truncate an error or message string for durable reason fields. */
export const changeMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 2000)

/** Report the recorded byte size of either comparison side when available. */
export const sideBytes = (side: Side): number | null => (side.kind === 'git' ? side.blob.bytes : side.kind === 'file' || side.kind === 'oversized' ? side.bytes : null)

/** Build the stable per-session/turn record key. */
export const turnKey = (sessionId: string, turnId: string): string => `${sessionId}:${turnId}`

/** User-facing message for turn changes that are no longer available after host lifecycle expiry. */
export const workspaceChangesExpired = '本轮 Diff 仅在原 Host / Session 生命周期内可用；重启或释放后无法读取。工具文件变更回执仍可单独打开。'
