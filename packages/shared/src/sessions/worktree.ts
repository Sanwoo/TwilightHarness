import { Type, type Static } from 'typebox'
import type { IpcMethod, IpcMethodsBridge } from '../common/ipc-contract.js'
import { LocalId } from '../common/identity.js'
import { ScopeInput } from '../common/ipc-contract.js'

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
export type WorktreeBridge = IpcMethodsBridge<typeof worktreeMethods>
export const worktreeToolSchemas = { create_worktree: CreateWorktreeSchema, restore_worktree: Type.Object({}, exact), enter_worktree: Type.Object({}, exact) }
export type WorktreeToolName = keyof typeof worktreeToolSchemas

export const worktreeMethods = {
  sessionWorktree: { channel: worktreeChannel, input: WorktreeInput, output: WorktreeViewSchema },
} as const satisfies Record<string, IpcMethod>
