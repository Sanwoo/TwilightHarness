/**
 * Module: sessions/conversation-store-types
 * Responsibility: public conversation store interfaces and persisted mailbox record schemas.
 * Boundary: shared DTO types and TypeBox schemas; no I/O or journal state.
 */
import { type SessionCatalog, type SessionMetadata, type WorktreeBinding } from '@workspace/shared/sessions'
import { type TaskCommand, type TaskState, type GoalState, TaskCommandSchema } from '@workspace/shared/tasks'
import { Type } from 'typebox'
import type { SessionSeed } from './session-journal.ts'
import { SavedChatInputSchema, type ConversationState, type SavedChatDraft, type SavedChatInput } from './conversation-schema.ts'

/** Persisted identity summary for one conversation entity. */
export interface ConversationIdentity {
  id: string
  projectId: string
  rootTaskId: string
  latestTaskId: string
  taskIds: string[]
  pending: boolean
  lastFailed: boolean
  revision: number
}
/** Lightweight persisted worktree reference owned by one conversation. */
export type ConversationWorktree = Pick<WorktreeBinding, 'path' | 'repositoryRoot' | 'branch'>
/** Persisted schema for one saved chat input entity. */
export const InputRecordSchema = Type.Object({ revision: Type.Integer(), input: SavedChatInputSchema }, { additionalProperties: false })
/** Persisted schema for one command intent entity. */
export const IntentSchema = Type.Object({ revision: Type.Integer(), command: TaskCommandSchema, status: Type.Enum(['pending', 'rejected', 'confirmed']) }, { additionalProperties: false })
/** One persisted command intent awaiting confirmation or rejection. */
export type Intent = { revision: number; command: TaskCommand; status: 'pending' | 'rejected' | 'confirmed' }
/** Conversation mailbox store over the session journal. */
export interface ConversationStore {
  flush: (id: string) => Promise<void>
  subscribe: (id: string, listener: () => void) => () => void
  identities: () => ConversationIdentity[]
  /** Read persisted worktree references; legacy records read only their binding field on demand (possibly cloning one old record). */
  worktreeBindings: () => { id: string; worktree: ConversationWorktree }[]
  chatDrafts: () => SavedChatDraft[]
  chatInputs: () => SavedChatInput[]
  saveChatDraft: (draft: SavedChatDraft, expectedRevision: number) => Promise<SavedChatDraft>
  saveChatInput: (input: SavedChatInput) => Promise<SavedChatInput>
  catalog: () => SessionCatalog
  editCatalog: (update: (catalog: SessionCatalog) => SessionCatalog) => Promise<SessionCatalog>
  goalAt: (id: string, boundary: number) => GoalState | undefined
  /** Close and detach open entity handles owned by a session before its journal files are deleted. */
  closeSessionHandles: (id: string, projectId: string, taskIds: readonly string[], sessionIds: readonly string[]) => Promise<void>
  create: (entry: SessionMetadata, ownerDeviceId: string, seed: SessionSeed | undefined, workspace: Pick<ConversationState, 'cwd' | 'worktree'>, goal?: GoalState) => Promise<SessionMetadata>
  find: (taskId: string) => ConversationState | undefined
  findById: (id: string) => ConversationState | undefined
  ensure: (task: TaskState) => Promise<ConversationState>
  /** Recheck call-specific authority at the durable commit boundary, together with the store's scope guard. */
  update: (id: string, update: (state: ConversationState) => ConversationState, beforeCommit?: () => void) => Promise<ConversationState>
  remember: (command: TaskCommand) => Promise<TaskCommand>
  forget: (id: string, rejected?: boolean) => Promise<void>
  drafts: () => TaskCommand[]
  outgoing: () => TaskCommand[]
}
