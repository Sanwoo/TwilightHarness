import type { ModelInput, ModelRoute, ModelSettings } from '@workspace/shared/capabilities'
import type { TaskState } from '@workspace/shared/tasks'
import { canonicalJson } from '@workspace/shared/common'
import type { ExecutionResources, ModelChatResources, TaskApi } from '../../kernel/contracts/profile.ts'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'

type ConfirmedModelRoute = Pick<ModelRoute, 'provider' | 'id' | 'baseURL' | 'api'>
type AgentState = NonNullable<TaskState['agent']>
type TaskModelCommitResources = Pick<TaskApi, 'updateTask'> & Pick<ModelChatResources, 'models' | 'modelTransaction'> & Pick<ExecutionResources, 'taskControl'>
export interface TaskContextSnapshot {
  context: AgentState['context']
  contextVersion: AgentState['contextVersion']
  checkpointMessages: AgentState['checkpointMessages']
  contextGeneration?: NonNullable<AgentState['contextGeneration']>
  contextResources?: NonNullable<AgentState['contextResources']>
  compaction?: NonNullable<AgentState['compaction']>
}

/** Snapshot task transcript fields mutated by compaction before committing a model switch. */
export const captureTaskContext = (task: TaskState): TaskContextSnapshot => {
  const agent = task.agent
  if (!agent) throw new LocalOperationError('会话维护不可用。')
  return structuredClone({
    context: agent.context,
    contextVersion: agent.contextVersion,
    checkpointMessages: agent.checkpointMessages,
    ...(agent.contextGeneration !== undefined ? { contextGeneration: agent.contextGeneration } : {}),
    ...(agent.contextResources !== undefined ? { contextResources: agent.contextResources } : {}),
    ...(agent.compaction !== undefined ? { compaction: agent.compaction } : {}),
  })
}

const taskContextKey = (agent: Partial<Pick<AgentState, 'context' | 'contextVersion' | 'checkpointMessages' | 'contextGeneration' | 'contextResources' | 'compaction'>>): string =>
  canonicalJson([agent.context, agent.contextVersion, agent.checkpointMessages, agent.contextGeneration ?? null, agent.contextResources ?? null, agent.compaction ?? null])

const restoredAgentContext = (agent: AgentState, snapshot: TaskContextSnapshot): AgentState => {
  const restored: AgentState = {
    ...agent,
    context: snapshot.context,
    contextVersion: snapshot.contextVersion,
    checkpointMessages: snapshot.checkpointMessages,
  }
  if (snapshot.contextGeneration === undefined) delete restored.contextGeneration
  else restored.contextGeneration = snapshot.contextGeneration
  if (snapshot.contextResources === undefined) delete restored.contextResources
  else restored.contextResources = snapshot.contextResources
  if (snapshot.compaction === undefined) delete restored.compaction
  else restored.compaction = snapshot.compaction
  return restored
}

/** Restore compacted context only while the task still holds the expected original model. */
export const restoreTaskContext = async (
  resources: Pick<TaskApi, 'readTask' | 'updateTask'>,
  input: Pick<ModelInput<'selectTaskModel'>, 'taskId' | 'expectedModel'>,
  snapshot: TaskContextSnapshot,
  guard?: () => void,
): Promise<void> => {
  const expectedModel = canonicalJson(input.expectedModel ?? null)
  const expectedContext = taskContextKey(snapshot)
  const sameModel = (agent: AgentState): boolean => canonicalJson(agent.model ?? null) === expectedModel
  const sameContext = (agent: AgentState): boolean => taskContextKey(agent) === expectedContext
  const current = resources.readTask(input.taskId)
  if (!current.agent || !sameModel(current.agent) || sameContext(current.agent)) return
  await resources.updateTask(
    input.taskId,
    (saved) => {
      if (!saved.agent || !sameModel(saved.agent)) throw new LocalOperationError('任务模型在上下文回滚前已变化，请刷新后核对。')
      return sameContext(saved.agent) ? saved : { ...saved, agent: restoredAgentContext(saved.agent, snapshot) }
    },
    guard,
  )
}

/** Commit task and default model changes at one serialized boundary; restore the task model if the second write fails. */
export const commitTaskModelSelection = async (
  resources: TaskModelCommitResources,
  input: Pick<ModelInput<'selectTaskModel'>, 'taskId' | 'expectedModel' | 'selection' | 'preserveProfileDefault'>,
  confirmedRoute: ConfirmedModelRoute,
  guards: { commit: () => void; rollback: () => void },
): Promise<ModelSettings> => {
  if (!resources.taskControl) throw new LocalOperationError('会话维护不可用。')
  const expectedModel = canonicalJson(input.expectedModel ?? null)
  const selection = canonicalJson(input.selection)
  const updateTask = async (): Promise<void> => {
    await resources.updateTask(
      input.taskId,
      (saved) => {
        if (!saved.agent || canonicalJson(saved.agent.model ?? null) !== expectedModel) throw new LocalOperationError('模型选择已改变，请刷新。')
        return { ...saved, agent: { ...saved.agent, model: input.selection } }
      },
      guards.commit,
    )
  }
  const commit = async (): Promise<ModelSettings> => {
    if (input.preserveProfileDefault === true) {
      await updateTask()
      return resources.models.view()
    }
    let taskUpdated = false
    try {
      await updateTask()
      taskUpdated = true
      return await resources.models.selectPrepared(input.selection, confirmedRoute, guards.commit)
    } catch (error: unknown) {
      if (!taskUpdated) throw error
      try {
        await resources.updateTask(
          input.taskId,
          (saved) => {
            if (!saved.agent || canonicalJson(saved.agent.model ?? null) !== selection) throw new LocalOperationError('任务模型在回滚前已变化，请刷新后核对。')
            const agent = { ...saved.agent }
            delete agent.model
            return { ...saved, agent: input.expectedModel ? { ...agent, model: input.expectedModel } : agent }
          },
          guards.rollback,
        )
      } catch (rollbackError: unknown) {
        throw new LocalOperationError('默认模型选择提交失败，且任务模型回滚失败；请刷新后手动核对任务模型。', { cause: rollbackError })
      }
      throw new LocalOperationError('默认模型选择提交失败，任务模型已回滚；请刷新后重试。', { cause: error })
    }
  }
  return resources.modelTransaction ? resources.modelTransaction(commit) : commit()
}
