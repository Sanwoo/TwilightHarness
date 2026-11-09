import { Type, type Static } from 'typebox'
import { ScopeInput, LocalId } from '../common/local.js'

const exact = { additionalProperties: false }
const path = Type.String({ minLength: 1, maxLength: 32768 })
export const CreateWorktreeSchema = Type.Object({ repository: path, from: Type.String({ minLength: 1, maxLength: 1024 }), name: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })) }, exact)
export type CreateWorktree = Static<typeof CreateWorktreeSchema>
export const WorktreeBindingSchema = Type.Object(
  {
    repositoryRoot: path,
    path,
    branch: Type.String({ minLength: 1, maxLength: 200 }),
    baseCommit: Type.String({ pattern: '^(?:[a-f0-9]{40}|[a-f0-9]{64})$' }),
    originalDirectory: path,
    gitCommonDir: path,
    gitDirectory: path,
  },
  exact,
)
export type WorktreeBinding = Static<typeof WorktreeBindingSchema>
export const WorktreeViewSchema = Type.Object(
  { cwd: Type.Union([path, Type.Null()]), worktree: Type.Union([WorktreeBindingSchema, Type.Null()]), status: Type.Enum(['none', 'ready', 'missing', 'unavailable']), message: Type.String() },
  exact,
)
export type WorktreeView = Static<typeof WorktreeViewSchema>
export const WorktreeInput = Type.Object({ ...ScopeInput.properties, projectId: LocalId, conversationId: LocalId, action: Type.Enum(['inspect', 'restore', 'leave', 'enter']) }, exact)
export type WorktreeRequest = Static<typeof WorktreeInput>
export const worktreeChannel = 'harness:session:worktree'
export interface WorktreeBridge {
  sessionWorktree: (input: WorktreeRequest) => Promise<WorktreeView>
}
export const worktreeToolSchemas = { create_worktree: CreateWorktreeSchema, restore_worktree: Type.Object({}, exact), enter_worktree: Type.Object({}, exact) }
export type WorktreeToolName = keyof typeof worktreeToolSchemas
