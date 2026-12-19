import { goalHost } from '../../automation/goals/goal-host.ts'

import { conversationView } from './conversation-execution.ts'

import { capabilityUsage, localSkillInventory } from '../agent/pi-capabilities.ts'

import type { TaskReceipt, TaskState, TaskView, TaskViewState } from '@workspace/shared/tasks'
import type { ConversationResources, PluginRuntime, ProfileScopeResources, TaskApi } from '../../kernel/contracts/profile.ts'

type ControlViewResources = Pick<PluginRuntime, 'trustedSkills'> & Pick<TaskApi, 'taskSummaries' | 'openTask'> & Pick<ProfileScopeResources, 'revision'> & Pick<ConversationResources, 'conversations'>
type Goals = ReturnType<typeof goalHost>

/** Read-only control projection; the Controller remains the owner of flights and admission. */
export const createTaskControlView = (
  resources: ControlViewResources,
  deviceId: string,
  stopping: (taskId: string) => boolean,
): {
  observe: (taskId?: string) => Promise<TaskView>
  projection: (state: TaskState) => TaskViewState
} => {
  const goals = goalHost(resources.conversations)
  return {
    observe: (taskId) => observeControlView(resources, deviceId, (state) => projectTaskView(resources, deviceId, stopping, goals, state), taskId),
    projection: (state) => projectTaskView(resources, deviceId, stopping, goals, state),
  }
}

const observeControlView = async (resources: ControlViewResources, deviceId: string, projection: (state: TaskState) => TaskViewState, taskId?: string): Promise<TaskView> => {
  const summaries = resources.taskSummaries()
  const selected = taskId ? summaries.filter((row) => row.taskId === taskId) : summaries
  const tasks: TaskView['tasks'] = []
  let commands: TaskReceipt[] = []
  // Project one body at a time; the complete directory must not retain every transcript.
  for (const summary of selected.filter((row) => row.owner === deviceId)) {
    const state = await resources.openTask(summary.taskId)
    if (!state.control || state.owner_device_id !== deviceId) continue
    tasks.push({ task: projection(state), current_project_version: resources.revision() })
    const receipts = [
      ...commands,
      ...state.control.receipts.slice(-50).map((row): TaskReceipt => ({ command: row.command, result: row.result })),
      ...(resources.conversations
        .find(state.taskId)
        ?.receipts.slice(-50)
        .map((row): TaskReceipt => ({ command: row.command, result: row.result })) ?? []),
    ]
    commands = [...new Map(receipts.map((receipt) => [receipt.command.command_id, receipt])).values()]
      .reverse()
      .sort((left, right): number => right.result.applied_at - left.result.applied_at)
      .slice(0, 100)
  }
  return {
    localSkills: localSkillInventory(resources.trustedSkills),
    tasks,
    commands,
  }
}

/** Project only control metadata, excluding files, credentials, tool payloads and local permissions. */
const projectTaskView = (resources: ControlViewResources, deviceId: string, stopping: (taskId: string) => boolean, goals: Goals, state: TaskState): TaskViewState => {
  if (!state.control || state.owner_device_id !== deviceId) throw new Error('Original device required')
  const conversation = resources.conversations.find(state.taskId)
  return {
    ...(conversation ? { conversation: conversationView(conversation, goals) } : {}),
    task_id: state.taskId,
    project_id: state.projectId,
    owner_device_id: state.owner_device_id,
    task_version: state.version,
    revision: state.revision,
    attempt: state.attempt,
    phase: state.phase,
    question_id: state.control.question_id,
    project_version: state.control.project_version,
    ...(state.agent
      ? {
          mode: state.agent?.mode,
          ...(state.agent?.model ? { model: state.agent?.model } : {}),
          agent_status: state.agent?.status,
          compaction: state.agent.compaction,
          execution: state.agent.execution && {
            ...state.agent.execution,
            ...(stopping(state.taskId) ? { status: 'stopping' as const } : {}),
          },
          capabilities: capabilityUsage(state),
          children: state.children
            .filter((child): boolean => !!child.work)
            .map((child) => ({
              id: child.id,
              role: child.work!.role,
              phase: child.phase,
              attempt: child.attempt,
              required: child.work!.required,
              dependencies: child.work!.dependencies,
            })),
        }
      : {}),
  }
}
