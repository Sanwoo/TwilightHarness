/** Task controller contracts: shared resources, options, flights and public control API types. */
import { type ModelRoute, type ModelSelection } from '@workspace/shared/capabilities'
import { type CreateWorktree, type InboxReceipt, type InboxSend } from '@workspace/shared/sessions'
import type { TaskCreateOptions } from './task-controller-create-options.ts'
import { type CreatedTask, type PiCreate, type TaskCommand, type TaskReceipt, type TaskState, type TaskView } from '@workspace/shared/tasks'
import type { CapabilityResources, ExecutionResources, ModelChatResources, PluginRuntime, ProfileScopeResources, TaskApi, WorkspaceResources } from '../../kernel/contracts/profile.ts'
import { type ModelRouteState } from '../../kernel/policy/index.ts'
import type { ChatServiceResources } from '../../sessions/chat-service.ts'
import type { SubagentHost } from '../agent/subagent-host.ts'

/** Resources required by the main task control service. */
export type TaskControllerResources = ChatServiceResources &
  Pick<ProfileScopeResources, 'scope' | 'projectSnapshot' | 'revision' | 'assertScope'> &
  Pick<TaskApi, 'createTask' | 'createTurnTask' | 'readTask' | 'updateTask' | 'openTask' | 'findTask' | 'taskSummaries'> &
  Pick<ModelChatResources, 'buildChatContext' | 'runtimeKey' | 'verifyChatInput'> &
  Pick<PluginRuntime, 'trustedSkills'> &
  Pick<ExecutionResources, 'executionSettings'> &
  Pick<CapabilityResources, 'ptc' | 'worktrees'> &
  Pick<WorkspaceResources, 'workspace' | 'requestImageAttachment'>

/** Confirmed model selection and route fixed by the main IPC boundary. */
export interface ConfirmedModelSelection {
  selection: ModelSelection
  route: ModelRoute
  binding?: ModelRouteState
  chatDocument?: string | null
}

/** Public task controller interface consumed by main IPC and profile wiring. */
export interface TaskController {
  maintain: <T>(taskId: string, action: (task: TaskState, signal: AbortSignal, admit: () => Promise<void>) => Promise<T>, purpose?: 'workspace') => Promise<T>
  subagents: SubagentHost
  wake: () => void
  send: (sessionId: string, input: InboxSend) => Promise<InboxReceipt>
  sendTeam: (sessionId: string, input: InboxSend) => Promise<InboxReceipt>
  confirmed: () => boolean
  view: (taskId?: string) => Promise<TaskView>
  create: (projectId: string, agent: PiCreate, forkId?: string, worktree?: CreateWorktree, sessionId?: string, prepared?: ConfirmedModelSelection, options?: TaskCreateOptions) => Promise<CreatedTask>
  submit: (command: TaskCommand, retain?: boolean) => Promise<TaskReceipt>
  confirmSubmission: (commandId: string, rejected: boolean) => Promise<null>
  reconnect: () => Promise<TaskView>
  disconnect: (mode?: 'pause' | 'recover') => Promise<void>
  close: () => Promise<void>
}

/** Construction options for one task controller instance. */
export interface TaskControllerOptions {
  resources: TaskControllerResources
  deviceId: string
  verify: () => Promise<void>
  /** Enabled only by the separately assembled test harness composition. */
  allowFakeModel?: boolean | undefined
  agentExecutor?: (task: TaskState, signal: AbortSignal, admit: () => Promise<void>, turn: TurnControl) => Promise<void>
}

/** Signal and idle callback handed to one agent execution flight. */
export interface TurnControl {
  signal: AbortSignal
  onIdle: () => void
}

/** Live execution flight tracked separately from serial control queue admission. */
export interface TaskFlight {
  abort: AbortController
  turn: AbortController
  turnIdle: boolean
  done: Promise<void>
  maintenance?: boolean
}
