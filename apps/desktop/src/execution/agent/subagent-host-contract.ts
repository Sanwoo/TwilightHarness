/** Shared contracts, resource slices and address helpers for the local Pi subagent host. */
import type { BlobRef } from '@workspace/shared/common'
import type { ChildState, SubagentResult, SubagentSend, SubagentStart, TaskState, TeamMessageContent } from '@workspace/shared/tasks'
import { subagentAttemptFinished, defaultExecutionSettings } from '@workspace/shared/tasks'
import type { actorActivations } from './actor-activations.ts'
import { SubagentError, type SubagentParent, type SubagentReceipt } from './managed-subagent-continuation.ts'
import type { PiResources } from './pi-resources.ts'

/** Minimal Host resource surface bound to one local subagent service. */
export type SubagentHostResources = Pick<
  PiResources,
  | 'registry'
  | 'trustedSkills'
  | 'conversations'
  | 'executionSettings'
  | 'findTask'
  | 'models'
  | 'projectSnapshot'
  | 'ptc'
  | 'plugins'
  | 'readArtifact'
  | 'readTask'
  | 'readTaskVersion'
  | 'scope'
  | 'taskControl'
  | 'updateTask'
  | 'workspace'
  | 'writeArtifact'
>

/** One child record paired with the task snapshot and parent address that own it. */
export interface ManagedChild {
  task: TaskState
  parent: SubagentParent
  child: ChildState
}

/** Local Pi service shared by Native tools and Host callers; no Workflow/Team scheduler is embedded here. */
export interface SubagentHost {
  start: (parent: SubagentParent, input: SubagentStart, mode?: 'spawn' | 'fork', signal?: AbortSignal, requestId?: string, childId?: string) => Promise<SubagentReceipt>
  relayTeam: (parent: SubagentParent, childId: string | undefined, content: TeamMessageContent, signal?: AbortSignal, requestId?: string) => Promise<void>
  send: (parent: SubagentParent, input: SubagentSend, signal?: AbortSignal, requestId?: string) => Promise<SubagentReceipt>
  inspect: (parent: SubagentParent, childId?: string) => { childId: string; attempt: number; phase: string; resident: boolean; mode: 'spawn' | 'fork'; title: string }[]
  wait: (parent: SubagentParent, childIds: string[], signal?: AbortSignal, timeoutMs?: number) => Promise<SubagentResult[]>
  interrupt: (parent: SubagentParent, childId: string) => Promise<void>
  dispose: (parent: SubagentParent, childId: string) => Promise<void>
  sendParent: (child: SubagentParent, text: string, requestId?: string) => Promise<void>
  settle: (task: TaskState) => Promise<boolean>
}

/** Shared helpers and activation state bound to one Host resource scope. */
export interface SubagentHostContext {
  resources: SubagentHostResources
  actors: ReturnType<typeof actorActivations>
  settings: () => ReturnType<typeof defaultExecutionSettings>
  blob: (task: TaskState, text: string) => BlobRef
  owner: (parent: SubagentParent) => TaskState
  members: (parent: SubagentParent) => ManagedChild[]
  member: (rows: ManagedChild[], childId: string) => ManagedChild
  receipt: (child: ChildState) => SubagentReceipt
  change: (signal?: AbortSignal, timeoutMs?: number) => Promise<void>
}

/** Throw a coded SubagentError for membership, admission and identity failures. */
export const fail: (code: string, message: string) => never = (code, message) => {
  throw new SubagentError(code, message)
}

/** Build the exact parent address inside one task snapshot. */
export const subagentParent = (task: TaskState, childId?: string): SubagentParent => ({
  taskId: task.taskId,
  id: childId ?? task.taskId,
  sessionId: childId ? task.children.find((child) => child.id === childId)!.work!.agent.sessionId : task.agent!.sessionId,
})

/** Report whether a child attempt is settled and cannot still be running. */
export const finished = (child: ChildState): boolean => subagentAttemptFinished(child.phase)
