import type { BlobRef } from '@workspace/shared/common'
import { type LifecycleEvent, type TaskState, type ToolRecovery, projectTurnExecution, TOOL_OUTCOME_UNKNOWN } from '@workspace/shared/tasks'
import type { ConversationResources, ExecutionPolicyResources, ProfileScopeResources, TaskApi, WorkspaceResources } from '../../kernel/contracts/profile.ts'
import { applyPiActorChange, projectPiActor, type PiActor, type PiActorState } from './pi-actor.ts'
import { materializePiTailResults, planPiTailRepair } from './pi-tail-plan.ts'

type Resources = Pick<ProfileScopeResources, 'scope'> & Pick<TaskApi, 'readTask' | 'updateTask'> & Pick<WorkspaceResources, 'readArtifact' | 'writeArtifact'>

/** Append facts from the durable prefix only. No executor, lifecycle hook or old Promise is invoked. */
export const repairPiTail = async (resources: Resources, task: TaskState, actor: PiActor = { kind: 'main' }, cause: ToolRecovery['cause'] = 'interrupted'): Promise<boolean> => {
  const saved = projectPiActor(task, actor)
  const execution = saved.agent.execution
  if (!execution || execution.outcome) return false
  const actorId = actor.kind === 'main' ? task.taskId : actor.id
  const read = (ref: BlobRef): string => resources.readArtifact(task.projectId, ref)
  const blob = (text: string): BlobRef => resources.writeArtifact({ ...resources.scope, projectId: task.projectId }, Buffer.from(text))
  const plan = planPiTailRepair(saved, actorId, read, cause)
  const timestamp = plan.messages.at(-1)?.timestamp ?? 0
  const commit = async (update: (value: PiActorState) => PiActorState, event?: LifecycleEvent): Promise<void> => {
    await resources.updateTask(task.taskId, (root) => {
      const current = projectPiActor(root, actor)
      if (root.version !== task.version || root.attempt !== task.attempt || current.agent.execution?.turnId !== execution.turnId) throw new Error('Tail repair target changed')
      const next = update(current)
      return applyPiActorChange(root, actor, event ? { ...next, agent: { ...next.agent, lifecycle: event, execution: projectTurnExecution(next.agent.execution, event) } } : next, 0)
    })
  }
  if (plan.results.length) {
    const restored = materializePiTailResults(saved, plan, actorId, actor.kind === 'main' ? task.attempt : actor.attempt, blob)
    await commit((value) => {
      const own = restored.tools.filter((row) => !row.actorId || row.actorId === actorId)
      let index = 0
      const tools = value.tools.map((row) => (!row.actorId || row.actorId === actorId ? own[index++]! : row))
      return {
        ...value,
        tools: [...tools, ...own.slice(index)],
        messages: restored.messages,
        agent: { ...value.agent, context: restored.agent.context, checkpointMessages: restored.agent.checkpointMessages, contextVersion: restored.agent.contextVersion },
      }
    })
  }
  for (const event of plan.events.filter((event) => event.type === 'step/end')) await commit((value) => value, event)
  await commit((value) => {
    const { control: _control, reservations: _reservations, runs: _runs, ...rest } = value
    return {
      ...rest,
      phase: 'requires_review',
      ...(value.reservations
        ? { reservations: value.reservations.map((row) => (row.actorId === actorId && row.status === 'reserved' ? { ...row, status: 'failed', outcome: 'interrupted' } : row)) }
        : {}),
      ...(value.runs
        ? { runs: value.runs.map((row) => (row.actorId === actorId && row.endedAt === undefined ? { ...row, status: 'interrupted', endedAt: Math.max(row.startedAt, timestamp) } : row)) }
        : {}),
      ...(value.control ? { control: { ...value.control, question_id: null } } : {}),
      agent: {
        ...value.agent,
        status: 'idle',
        notice: `旧轮已中断，恢复未执行任何工具。${value.tools.some((row) => (!row.actorId || row.actorId === actorId) && row.recovery?.code === TOOL_OUTCOME_UNKNOWN) ? '存在结果未知的工具调用，请先核验外部状态；可能有副作用时取得用户决定。' : ''}发送新输入将开启新轮，排队输入保持静置。`,
      },
    }
  }, plan.events.at(-1)!)
  return true
}

/** Repair under the existing writer leases before reopening execution admission. Inbox rows retain their claims. */
export const repairInterruptedTasks = async (
  resources: Resources & Pick<TaskApi, 'listTasks'> & Pick<ConversationResources, 'conversations'> & Pick<ExecutionPolicyResources, 'executionPolicy'>,
): Promise<void> => {
  for (const task of resources.listTasks()) {
    if (!task.agent || (task.agent.mode === 'fake' && !resources.executionPolicy.allowFakeModel)) continue
    const actors: PiActor[] = [
      { kind: 'main' },
      ...task.children.filter((child) => !!child.work).map((child): PiActor => ({ kind: 'child', id: child.id, attempt: child.attempt, role: child.work!.role })),
    ]
    for (const actor of actors) {
      const actorId = actor.kind === 'main' ? task.taskId : actor.id
      if (projectPiActor(resources.readTask(task.taskId), actor).agent.compaction?.status === 'running')
        await resources.updateTask(task.taskId, (root) => {
          const current = projectPiActor(root, actor)
          const { reservations: _reservations, ...currentRest } = current
          return applyPiActorChange(
            root,
            actor,
            {
              ...currentRest,
              agent: { ...current.agent, compaction: { ...current.agent.compaction!, status: 'failed', endedAt: Date.now(), error: '上次上下文维护已中断；恢复保留最后确认的模型视图，未重发摘要。' } },
              ...(current.reservations
                ? {
                    reservations: current.reservations.map((row) =>
                      row.actorId === actorId && row.purpose === 'compaction' && row.status === 'reserved' ? { ...row, status: 'failed', outcome: 'interrupted' } : row,
                    ),
                  }
                : {}),
            },
            0,
          )
        })
      await repairPiTail(resources, resources.readTask(task.taskId), actor)
    }
    const current = resources.readTask(task.taskId)
    const conversation = resources.conversations.find(task.taskId)
    if (current.agent?.execution?.outcome === 'interrupted' && conversation?.latestTaskId === task.taskId && (!conversation.held || conversation.reviewWake))
      await resources.conversations.update(conversation.id, (state) => {
        const next = { ...state, held: true }
        delete next.reviewWake
        return next
      })
  }
}
