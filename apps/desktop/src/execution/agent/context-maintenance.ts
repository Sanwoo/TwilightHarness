import type { ModelRoute, ModelSelection } from '@workspace/shared/capabilities'
import type { TaskState } from '@workspace/shared/tasks'
import type { ModelChatResources, PluginRuntime, ProfileScopeResources, TaskApi, WorkspaceResources } from '../../kernel/contracts/profile.ts'
import { verifyConversationHistory } from '../control/conversation-execution.ts'
import { piModelRoute } from '../models/pi-model.ts'
import { createContextCompactor, modelTranscript, type ConfirmedCompactionRoute } from './context-compaction.ts'
import { projectPiActor } from './pi-actor.ts'
import { verifyPiInputs } from './pi-verifier.ts'

type ContextMaintenanceResources = Pick<ProfileScopeResources, 'scope' | 'projectSnapshot'> &
  Pick<TaskApi, 'readTask' | 'readTaskVersion' | 'updateTask'> &
  Pick<WorkspaceResources, 'readArtifact' | 'writeArtifact' | 'readText' | 'readImageAttachment' | 'requestImageAttachment'> &
  Pick<ModelChatResources, 'models' | 'runtimeKey'> &
  Pick<PluginRuntime, 'registry'>

/** Maintenance borrows the controller's execution slot, with no new Turn, Step or Inbox claim. */
export const compactTaskContext = async (
  resources: ContextMaintenanceResources,
  task: TaskState,
  signal: AbortSignal,
  admit: () => Promise<void>,
  selection?: ModelSelection,
  preparedModel?: ModelRoute,
  scopeGuard?: () => void,
  confirmedRoute?: ConfirmedCompactionRoute,
): Promise<void> => {
  const state = (): ReturnType<typeof projectPiActor> => projectPiActor(resources.readTask(task.taskId), { kind: 'main' })
  const boundary = async (): Promise<void> => {
    signal.throwIfAborted()
    scopeGuard?.()
    await admit()
    const current = state()
    verifyPiInputs(resources.registry, current, current.agent, resources.projectSnapshot(task.projectId))
    verifyConversationHistory(resources, current)
    scopeGuard?.()
    signal.throwIfAborted()
  }
  await boundary()
  const target = state().agent.mode === 'real' ? (preparedModel ?? (await resources.models.prepare(selection ?? state().agent.model)).model) : piModelRoute
  const compactor = createContextCompactor({
    resources,
    state,
    signal,
    boundary,
    sessionId: task.conversation?.id ?? task.agent!.sessionId,
    turnId: task.agent!.execution?.turnId ?? task.conversation?.turnId ?? task.taskId,
    actorId: task.taskId,
    save: async (update, beforeCommit) =>
      projectPiActor(
        await resources.updateTask(
          task.taskId,
          (root) => {
            const next = { ...update(projectPiActor(root, { kind: 'main' })) }
            delete next.browser
            return { ...root, ...next }
          },
          () => {
            scopeGuard?.()
            beforeCommit?.()
          },
        ),
        { kind: 'main' },
      ),
  })
  await compactor.compact(modelTranscript(resources, state()), target, selection ? 'model-switch' : 'manual', undefined, confirmedRoute)
}
