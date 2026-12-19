/** Shared contracts for the Session-owned Team host and its delegated operations. */
import { type ChangeNotifier } from '@workspace/shared/common'
import type { SpawnTeammate, TaskState, TeamAction, TeamCreateTask, TeamMember, TeamReceipt, TeamState, TeamTaskView, TeamUpdateTask, TeamView } from '@workspace/shared/tasks'
import type { SubagentParent } from '../execution/agent/subagent-host.ts'
import type { actorActivations } from '../execution/agent/actor-activations.ts'
import type { subagentHost } from '../execution/agent/subagent-host.ts'
import type { ConversationState } from './conversation-store.ts'

/** Authenticated Team caller identity pinned to a task version and attempt. */
export interface TeamCaller extends SubagentParent {
  taskVersion: number
  attempt: number
}

/** Team facts use the Lead's existing Session commit owner; executions remain ordinary children. */
export interface TeamHost {
  read: (task: TaskState) => Promise<TeamView>
  list: (caller: TeamCaller) => TeamState
  spawn: (caller: TeamCaller, input: SpawnTeammate, signal?: AbortSignal, requestId?: string) => Promise<TeamMember>
  createTask: (caller: TeamCaller, input: TeamCreateTask, signal?: AbortSignal) => Promise<TeamTaskView>
  updateTask: (caller: TeamCaller, input: TeamUpdateTask, signal?: AbortSignal) => Promise<TeamTaskView>
  send: (caller: TeamCaller, target: string, message: string, signal?: AbortSignal, requestId?: string) => Promise<void>
  wait: (caller: TeamCaller, signal?: AbortSignal, timeoutMs?: number) => Promise<{ timedOut: boolean; noProgress?: string }>
  act: (task: TaskState, action: TeamAction) => Promise<TeamReceipt>
  subscribe: (listener: () => void) => () => void
}

/** Resources accepted by the Team host, derived from the subagent host contract. */
export type TeamResources = Parameters<typeof subagentHost>[0]

/** Authorized Lead or teammate address inside one durable Session. */
export interface TeamAddress {
  task: TaskState
  session: ConversationState
  id: string
  name: string
  lead: boolean
}

/** Explicit context shared by Team authorization, commit, view and action helpers. */
export interface TeamContext {
  resources: TeamResources
  conversations: TeamResources['conversations']
  actors: ReturnType<typeof actorActivations>
  provisioning: Set<string>
  changes: ChangeNotifier
  session: (task: TaskState) => ConversationState
  facts: (saved: ConversationState) => TeamState
  authorize: (caller: TeamCaller, saved?: ConversationState) => TeamAddress
  commit: (caller: TeamCaller, apply: (team: TeamState) => TeamState, signal?: AbortSignal) => Promise<TeamState>
  childRecord: (member: TeamMember) => { task: TaskState; child: TaskState['children'][number] } | undefined
  settle: (id: string, member: TeamMember, phase: 'active' | 'failed', error?: string) => Promise<void>
}
