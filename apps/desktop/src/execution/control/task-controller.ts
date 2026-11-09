import { initializeTaskAgent } from './task-agent-initialization.ts'
import { createTaskControlView } from './task-control-view.ts'
import { createSerialQueue } from '../../storage/serial-queue.ts'
import { goalHost } from '../../goals/goal-host.ts'
import { createGoalDriver } from '../../goals/goal-driver.ts'
import { compactTaskContext } from '../agent/context-maintenance.ts'
import { operationApprovals } from '../../approvals/operation-approvals.ts'
import { appendInbox, inboxReceipt, prepareInboxSend, prepareTeamInboxSend } from '../../sessions/inbox-execution.ts'
import { userQuestions } from './user-questions.ts'
import { LocalOperationError, ModelUnavailableError } from '../../storage/local-error.ts'
import { actorActivations } from '../agent/actor-activations.ts'
import { subagentHost, verifySubagentResume, SubagentError, type SubagentHost } from '../agent/subagent-host.ts'
import { readChatSubmission, buildChatContext, admitChatImages } from '../../sessions/chat-service.ts'
import { authorizeSubagent, childContinuationReason } from '../agent/subagent-access.ts'
import { receiveConversation, buildConversationTask, claimConversationTurn, hasReviewWake } from './conversation-execution.ts'
import { createForkTask } from '../../sessions/session-fork.ts'
import {
  isConversationAction,
  commandBoundaryRejection,
  canonicalJson,
  isCompactCommand,
  parsePlanCommand,
  selectPlanMode,
  parseDto,
  InboxSendSchema,
  TeamInboxSendSchema,
  isTaskCommandRetry,
  taskTerminal,
  safeCommandText,
  type TaskCommand,
  type CreatedTask,
  type CreateWorktree,
  type TaskReceipt,
  type TaskView,
  type TaskState,
  type PiCreate,
  type InboxSend,
  type InboxReceipt,
} from '@workspace/shared'
import { applyTaskCommand } from './task-transition.ts'
import { hasUnknownPiEffects } from '../agent/pi-recovery.ts'

import { stopChildren } from '../agent/pi-delegation.ts'

import type { ProfileResources } from '../../app/profile-services.ts'

export interface TaskController {
  maintain: <T>(taskId: string, action: (task: TaskState, signal: AbortSignal, admit: () => Promise<void>) => Promise<T>, purpose?: 'workspace') => Promise<T>
  subagents: SubagentHost
  wake: () => void
  send: (sessionId: string, input: InboxSend) => Promise<InboxReceipt>
  sendTeam: (sessionId: string, input: InboxSend) => Promise<InboxReceipt>
  confirmed: () => boolean
  view: (taskId?: string) => Promise<TaskView>
  create: (projectId: string, agent: PiCreate, forkId?: string, worktree?: CreateWorktree, sessionId?: string) => Promise<CreatedTask>
  submit: (command: TaskCommand, retain?: boolean) => Promise<TaskReceipt>
  confirmSubmission: (commandId: string, rejected: boolean) => Promise<null>
  reconnect: () => Promise<TaskView>
  disconnect: () => Promise<void>
  close: () => Promise<void>
}
interface Options {
  resources: ProfileResources
  deviceId: string
  verify: () => Promise<void>
  agentExecutor?: (task: TaskState, signal: AbortSignal, admit: () => Promise<void>, turn: TurnControl) => Promise<void>
}
export interface TurnControl {
  signal: AbortSignal
  onIdle: () => void
}

/** Own local task commands and durable receipts in the authenticated Host. */
export const createTaskController = (options: Options): TaskController => {
  const { resources } = options
  const goals = goalHost(resources.conversations)
  let connected = true
  let closed = false
  let closing: Promise<void> | undefined
  const queue = createSerialQueue()
  const flights = new Map<string, { abort: AbortController; turn: AbortController; turnIdle: boolean; done: Promise<void>; maintenance?: boolean }>()
  /** Serialize inbox effects and persist acknowledgement state without blocking an in-flight abort. */
  const serial = <T>(action: () => Promise<T>): Promise<T> => {
    return queue.run(async (): Promise<T> => {
      if (closed) throw new Error('Local task control closed')
      return action()
    })
  }
  const { observe } = createTaskControlView(resources, options.deviceId, (taskId) => {
    const flight = flights.get(taskId)
    return !!flight?.turn.signal.aborted && !flight.maintenance && !flight.turnIdle
  })
  /** Keep only tasks whose original profile/device authority still matches this installation's session. */
  const owned = (): TaskState[] => {
    const pending = new Set(
      resources.conversations
        .identities()
        .filter((row) => row.pending)
        .map((row) => row.rootTaskId),
    )
    return resources
      .taskSummaries()
      .filter((row) => row.owner === options.deviceId && (!taskTerminal(row.phase as TaskState['phase']) || pending.has(row.taskId)))
      .map((row) => resources.readTask(row.taskId))
      .filter((state) => !!state.control && state.owner_device_id === options.deviceId)
  }
  /** A control tombstone never removes local history or changes local task ownership. */
  const deleted = (projectId: string): boolean => !resources.projectSnapshot(projectId)
  /** Retain profile-local checkpoints independently of the task control service. */
  const active = (): TaskState[] => owned().filter((state): boolean => !deleted(state.projectId))
  /** Fail closed on connectivity loss while preserving known results and unresolved external intents. */
  const pause = async (disconnect = true, projectId?: string): Promise<void> => {
    goals.disarm()
    if (disconnect) {
      connected = false
    }
    for (const [id, flight] of flights) if (!projectId || resources.readTask(id).projectId === projectId) flight.abort.abort()
    for (const identity of resources.conversations.identities().filter((row) => row.pending && (!projectId || row.projectId === projectId))) {
      const conversation = resources.conversations.find(identity.rootTaskId)!
      if (!conversation.held) await resources.conversations.update(conversation.id, (saved) => ({ ...saved, held: true, reviewWake: undefined }))
    }
    for (const state of owned().filter((state): boolean => !projectId || state.projectId === projectId)) {
      if (!taskTerminal(state.phase) && state.phase !== 'paused')
        await resources.updateTask(state.taskId, (saved): TaskState => ({
          ...stopChildren(saved, 'paused'),
          phase: hasUnknownPiEffects(saved)
            ? 'requires_review'
            : saved.agent?.browser?.status === 'waiting_human' || saved.children.some((child) => child.phase === 'waiting' && child.work?.browser?.status === 'waiting_human')
              ? 'waiting'
              : 'paused',
        }))
    }
  }
  /** Reject commands against the local committed boundary; text never becomes a tool or permission request. */
  const reason = (state: TaskState, command: TaskCommand): string | null => {
    if (!connected) return 'disconnected'
    if (command.action.kind === 'submit_turn' && flights.get(state.taskId)?.maintenance) return 'model_maintenance_busy'
    if (deleted(state.projectId)) return 'project_deleted'
    const boundary = commandBoundaryRejection({ ...state, task_version: state.version }, command, Date.now())
    if (boundary) return boundary
    const conversation = resources.conversations.find(state.taskId)
    if (conversation?.pendingWorktree && command.action.kind !== 'stop') return 'worktree_setup_required'
    if (conversation && resources.conversations.catalog().entries.some((entry): boolean => entry.id === conversation.id && entry.archived)) return 'conversation_archived'
    if ('text' in command.action && !safeCommandText(command.action.text)) return 'sensitive_input'
    if (command.action.kind === 'cancel_child' || command.action.kind === 'retry_child') {
      const childId = command.action.childId
      const child = state.children.find((row): boolean => row.id === childId)
      if (
        (command.action.childAttempt !== undefined && command.action.childAttempt !== child?.attempt) ||
        (command.action.parentAttempt !== undefined && command.action.parentAttempt !== state.attempt)
      )
        return 'child_attempt_changed'
      if (!child?.work) return 'child_unavailable'
      if (command.action.kind === 'retry_child' && child.work.subagent) return 'use_child_followup'
      if (command.action.kind === 'retry_child' && child.work.role === 'browser') return 'local_browser_review_required'
      if (command.action.kind === 'retry_child' && state.tools.some((tool): boolean => !tool.result && (!tool.actorId || tool.actorId === childId))) return 'unknown_effect_requires_review'
      if (command.action.kind === 'retry_child' && !['requires_review', 'cancelled', 'paused'].includes(child.phase)) return 'child_not_retryable'
      if (command.action.kind === 'cancel_child' && ['completed', 'cancelled'].includes(child.phase)) return 'child_terminal'
    }
    if (command.action.kind === 'continue_child') {
      const action = command.action
      const child = state.children.find((row): boolean => row.id === action.childId)
      if (!child || child.version !== state.version || child.attempt !== action.childAttempt || state.attempt !== action.parentAttempt) return 'child_attempt_changed'
      if (!child.work) return 'child_unavailable'
      if (!actorActivations(resources.scope).parentAvailable(state, child.work!.parentId)) return 'parent_unavailable'
      const accepted = child.work?.inputs?.find((row) => row.requestId === action.requestId)
      if (accepted && (accepted.delivery !== action.delivery || resources.readArtifact(state.projectId, accepted.content) !== action.text)) return 'input_identity_reused'
      const unavailable = childContinuationReason(state, child)
      if (unavailable) return unavailable
      try {
        authorizeSubagent(resources, state, child)
        if (child.work.subagent) verifySubagentResume(resources, state, child)
        const project = resources.projectSnapshot(state.projectId)
        if (state.agent?.mode === 'real' && (!project?.permissions.modelSend || !state.authorization?.modelSend)) return 'model_permission_revoked'
      } catch (error: unknown) {
        return error instanceof SubagentError ? error.code.toLowerCase() : 'source_permission_revoked'
      }
    }
    if (command.action.kind === 'continue' || command.action.kind === 'continue_child') {
      if (command.action.kind === 'continue' && hasUnknownPiEffects(state)) return 'unknown_effect_requires_review'
      if (command.action.kind === 'continue' && state.phase !== 'paused' && state.phase !== 'ready') return 'state_changed'
      const version = resources.revision()
      if (version !== command.action.project_version) return 'project_version_changed'
    }
    return null
  }
  const maintenanceReason = (task: TaskState, purpose?: 'workspace'): string | null => {
    const conversation = resources.conversations.find(task.taskId)
    if (!connected || !task.agent || task.owner_device_id !== options.deviceId || deleted(task.projectId)) return 'maintenance_unavailable'
    if (
      flights.has(task.taskId) ||
      (purpose === 'workspace' ? task.phase === 'running' : !taskTerminal(task.phase)) ||
      (task.agent.execution && !task.agent.execution.outcome) ||
      task.control?.in_flight
    )
      return 'compact_busy'
    if (conversation && (conversation.latestTaskId !== task.taskId || conversation.turns.some((row) => ['waiting', 'claimed', 'processing'].includes(row.status)))) return 'compact_busy'
    if (hasUnknownPiEffects(task)) return 'unknown_effect_requires_review'
    return null
  }
  const maintenance = <T>(task: TaskState, action: (task: TaskState, signal: AbortSignal, admit: () => Promise<void>) => Promise<T>, purpose?: 'workspace'): Promise<T> => {
    const rejected = maintenanceReason(task, purpose)
    if (rejected) throw new LocalOperationError('会话需要空闲且没有待执行输入，才能进行上下文维护。')
    const abort = new AbortController()
    const turn = new AbortController()
    const signal = AbortSignal.any([abort.signal, turn.signal])
    const { promise: done, resolve: finish } = Promise.withResolvers<void>()
    flights.set(task.taskId, { abort, turn, turnIdle: false, done, maintenance: true })
    const admit = async (): Promise<void> => {
      signal.throwIfAborted()
      await options.verify()
      const current = resources.readTask(task.taskId)
      if (!connected || current.version !== task.version || current.attempt !== task.attempt || current.owner_device_id !== options.deviceId || deleted(current.projectId))
        throw new LocalOperationError('上下文维护的会话权限已改变。')
      signal.throwIfAborted()
    }
    return action(task, signal, admit).finally(() => {
      flights.delete(task.taskId)
      finish()
      wake()
    })
  }
  /** Atomically save dedupe, effect and receipt, then acknowledge only that saved result. */
  const receive = async (command: TaskCommand): Promise<void> => {
    let state = resources.readTask(command.task_id)
    if (command.action.kind === 'submit_form') {
      await options.verify()
      await userQuestions(resources).answer(state, command, () => reason(resources.readTask(state.taskId), command))
      return
    }
    if (isConversationAction(command.action)) {
      const compact = command.action.kind === 'submit_turn' && isCompactCommand(command.action.text)
      const receipt = await receiveConversation(
        resources,
        state,
        command,
        (): string | null => reason(resources.readTask(state.taskId), command) ?? (compact ? maintenanceReason(resources.readTask(state.taskId)) : null),
      )
      if (receipt.status === 'applied' && command.action.kind === 'manage_goal' && command.action.change.operation === 'pause') {
        const latest = resources.conversations.find(state.taskId)!.latestTaskId
        flights.get(latest)?.turn.abort({ kind: 'user' })
      }
      if (receipt.status === 'applied' && command.action.kind === 'manage_goal' && command.action.change.operation === 'resume') {
        const session = resources.conversations.find(state.taskId)!
        const latest = resources.readTask(session.latestTaskId)
        // A restored claim may have allocated its Task without ever opening a Turn. Retire only that old seed.
        if (
          latest.phase === 'paused' &&
          !latest.agent?.execution &&
          !flights.has(latest.taskId) &&
          session.turns.some((row) => row.taskId === latest.taskId && row.source.kind === 'goal' && !row.goalAdmission)
        ) {
          const retired = await resources.updateTask(latest.taskId, (saved) => ({ ...saved, phase: 'cancelled' }))
          await resources.conversations.update(session.id, (saved) => goals.resumeState(saved, retired))
        }
      }
      if (compact && receipt.status === 'applied') void maintenance(resources.readTask(state.taskId), (task, signal, admit) => compactTaskContext(resources, task, signal, admit)).catch((): void => {})
      return
    }
    const previous = state.control!.receipts.find((row) => row.command.command_id === command.command_id)
    if (previous) {
      if (canonicalJson(previous.command) !== canonicalJson(command)) throw new Error('Command id reused')
      return
    }
    await options.verify()
    const action = command.action
    if (action.kind === 'continue_child') {
      const child = state.children.find((row) => row.id === action.childId)
      if (child?.work?.subagent && ['completed', 'cancelled', 'requires_review', 'paused'].includes(child.phase)) {
        await actorActivations(resources.scope).drain(state, child.id)
        state = resources.readTask(command.task_id)
      }
    }
    const accepted = action.kind === 'continue_child' ? state.children.find((row) => row.id === action.childId)?.work?.inputs?.find((row) => row.requestId === action.requestId) : undefined
    const actors = actorActivations(resources.scope)
    const child = action.kind === 'continue_child' ? state.children.find((row) => row.id === action.childId) : undefined
    const cold = child?.work && !accepted && reason(state, command) === null && !actors.has(state, child.id)
    const reserved =
      !!cold &&
      actors.reserve(
        state,
        child!.id,
        child!.work!.parentId,
        child!.work!.subagent && ['completed', 'cancelled', 'requires_review', 'paused'].includes(child!.phase) ? child!.attempt + 1 : child!.attempt,
        resources.executionSettings().settings.maxActiveSubagents,
      )
    const capacityRejection = cold && child!.work!.depth > resources.executionSettings().settings.maxDepth ? 'depth_limit_reached' : cold && !reserved ? 'activation_limit_reached' : null
    let applied = false
    try {
      const message =
        reason(state, command) === null && !capacityRejection && action.kind === 'continue_child'
          ? (accepted?.content ?? resources.writeArtifact({ ...resources.scope, projectId: state.projectId }, Buffer.from(action.text)))
          : null
      const saved = await resources.updateTask(state.taskId, (saved): TaskState => {
        const rejected = capacityRejection ?? reason(saved, command)
        if (!rejected && action.kind === 'stop') {
          const session = resources.conversations.find(saved.taskId)
          const goalTaskId = session && goals.stop(session)
          if (goalTaskId) flights.get(goalTaskId)?.turn.abort({ kind: 'user' })
          if (!saved.agent?.execution?.outcome || flights.get(state.taskId)?.maintenance) flights.get(state.taskId)?.turn.abort({ kind: 'user' })
        }
        const childInterrupted = !rejected && action.kind === 'cancel_child' && !!saved.children.find((child) => child.id === action.childId)?.work?.subagent
        if (!childInterrupted && !rejected && (action.kind === 'cancel_child' || action.kind === 'retry_child')) actors.cancel(saved, action.childId)
        return applyTaskCommand(childInterrupted && action.kind === 'cancel_child' ? actors.interrupt(saved, action.childId) : saved, command, {
          rejected,
          message,
          unknownEffects: !rejected && action.kind === 'stop' && hasUnknownPiEffects(saved, saved.taskId),
          settling: !!flights.get(state.taskId) && !flights.get(state.taskId)!.turnIdle,
          childInterrupted,
          now: Date.now(),
        })
      })
      applied = saved.control!.receipts.at(-1)?.result.status === 'applied'
      if (applied && action.kind === 'continue_child') actors.reactivate(saved, action.childId, saved.children.find((row) => row.id === action.childId)!.attempt)
      const sessionId = resources.conversations.find(state.taskId)?.id
      if (applied && action.kind === 'stop' && sessionId) await userQuestions(resources).cancel(sessionId)
    } finally {
      actors.settleAdmission(state, reserved ? [child!.id] : [], applied)
    }
    if (command.action.kind === 'continue' && resources.readTask(state.taskId).control!.receipts.at(-1)?.result.status === 'applied') {
      const conversation = resources.conversations.find(state.taskId)
      if (conversation) await resources.conversations.update(conversation.id, (saved) => ({ ...saved, held: false }))
    }
  }
  /** Reconcile durable claims and completion before admitting each independent root. */
  const advanceConversations = async (): Promise<void> => {
    for (const root of active()) {
      let conversation = resources.conversations.find(root.taskId)
      if (!conversation || conversation.rootTaskId !== root.taskId) continue
      if (
        conversation.turns.some(
          (turn) =>
            !turn.taskId &&
            !!turn.step &&
            taskTerminal(resources.readTask(turn.step.taskId).phase) &&
            (turn.status === 'claimed' || (turn.status === 'consumed' && resources.readTask(turn.step.taskId).phase !== 'completed')),
        )
      ) {
        conversation = await resources.conversations.update(conversation.id, (saved) => ({
          ...saved,
          turns: saved.turns.map((turn) => {
            if (turn.taskId || !turn.step || !['claimed', 'consumed'].includes(turn.status)) return turn
            const target = resources.readTask(turn.step.taskId)
            if (!taskTerminal(target.phase) || (turn.consumedAt !== undefined && target.phase === 'completed')) return turn
            return {
              ...turn,
              revision: turn.revision + 1,
              status: 'failed' as const,
              notice:
                turn.consumedAt === undefined
                  ? turn.included.length
                    ? '请求已构建，模型提交未确认；记录已保留，请核验后显式重发。'
                    : '输入尚未进入模型请求；原文与领取记录已保留，请核验后显式重发。'
                  : '输入已提交请求，但本轮执行失败或停止；提交记录已保留，请核验后显式重发。',
            }
          }),
        }))
      }
      const current = conversation.turns.find((turn): boolean => turn.status === 'processing')
      const executed = current?.taskId ? resources.findTask(current.taskId) : undefined
      if (current && executed && taskTerminal(executed.phase) && (!flights.has(executed.taskId) || flights.get(executed.taskId)!.turnIdle)) {
        conversation = await resources.conversations.update(conversation.id, (saved) => ({
          ...saved,
          held: saved.held || (executed.phase !== 'completed' && executed.phase !== 'cancelled' && executed.agent?.execution?.outcome !== 'aborted' && !hasReviewWake(saved, executed)),
          turns: saved.turns.map((turn) =>
            turn.id === current.id
              ? {
                  ...turn,
                  revision: turn.revision + 1,
                  status: executed.phase === 'completed' ? ('completed' as const) : ('failed' as const),
                  notice: executed.phase === 'completed' ? '' : '执行已停止或需要核验；要求已保留。',
                }
              : turn,
          ),
        }))
      }
      if (
        (flights.has(conversation.latestTaskId) && !flights.get(conversation.latestTaskId)!.turnIdle) ||
        resources.readTask(conversation.latestTaskId).phase === 'running' ||
        conversation.held ||
        deleted(root.projectId)
      )
        continue
      if (conversation.turns.some((turn): boolean => turn.status === 'processing')) continue
      if (!conversation.turns.some((turn): boolean => (turn.wakeup && turn.status === 'waiting') || (!!turn.taskId && turn.status === 'claimed'))) continue
      const latest = resources.readTask(conversation.latestTaskId)
      if (latest.phase !== 'completed' && !hasReviewWake(conversation, latest)) continue
      const turn = await claimConversationTurn(resources, conversation)
      if (!turn || turn.status === 'processing') continue
      if (turn.source.kind === 'goal' && !goals.valid(resources.conversations.find(root.taskId)!, turn)) {
        wake()
        continue
      }
      try {
        await options.verify()
      } catch (error) {
        goals.fail(resources.conversations.find(root.taskId)!, turn.source)
        await resources.conversations.update(conversation.id, (saved) => ({ ...saved, held: true, reviewWake: undefined }))
        throw error
      }
      if (resources.readTask(turn.submittedTaskId).version !== turn.submittedTaskVersion || resources.revision() !== turn.projectVersion) {
        goals.fail(resources.conversations.find(root.taskId)!, turn.source)
        await resources.conversations.update(conversation.id, (saved) => ({
          ...saved,
          held: true,
          reviewWake: undefined,
          turns: saved.turns.map((row) => (row.id === turn.id ? { ...row, status: 'failed' as const, revision: row.revision + 1, notice: '授权或项目版本已改变；要求已保留，未启动。' } : row)),
        }))
        continue
      }
      let next = resources.findTask(turn.taskId!)
      if (!next) {
        let candidate: TaskState
        try {
          candidate = buildConversationTask(resources, conversation, turn)
          if (candidate.agent?.mode === 'real') {
            await resources.models.prepare(candidate.agent.model)
            resources.runtimeKey(resources.scope, root.projectId, candidate.agent.model)
          }
        } catch (error: unknown) {
          goals.fail(resources.conversations.find(root.taskId)!, turn.source)
          await resources.conversations.update(conversation.id, (saved) => ({
            ...saved,
            held: true,
            reviewWake: undefined,
            turns: saved.turns.map((row) =>
              row.id === turn.id
                ? { ...row, status: 'failed' as const, revision: row.revision + 1, notice: error instanceof ModelUnavailableError ? error.message : '历史、来源权限或上下文额度无法核验；要求已保留。' }
                : row,
            ),
          }))
          continue
        }
        next = await resources.createTurnTask(candidate)
      }
      // The ready checkpoint is never runnable until its claim is durably associated with this head.
      await resources.conversations.update(conversation.id, (saved) => ({
        ...saved,
        latestTaskId: next!.taskId,
        reviewWake: undefined,
        turns: saved.turns.map((row) => (row.id === turn.id ? { ...row, revision: row.revision + 1, status: 'processing' as const } : row)),
      }))
      await resources.updateTask(next.taskId, (saved): TaskState => ({ ...saved, phase: 'running' }))
      wake()
    }
  }
  const reconnect = async (): Promise<TaskView> => {
    await options.verify()
    await pause()
    connected = true
    for (const identity of resources.conversations.identities()) {
      const task = resources.findTask(identity.rootTaskId)
      if (task?.agent && task.owner_device_id === options.deviceId && !deleted(task.projectId)) actorActivations(resources.scope).attach(task)
    }
    return observe()
  }
  const refresh = async (): Promise<void> => {
    await options.verify()
    await advanceConversations()
  }
  /** Run the trusted local executor after reconciling committed commands and installation ownership. */
  const step = async (taskId: string): Promise<void> => {
    if (flights.has(taskId)) return flights.get(taskId)!.done
    if (!connected || !options.agentExecutor) throw new Error('Local executor unavailable or busy')
    const piTask = resources.readTask(taskId)
    if (deleted(piTask.projectId)) throw new Error('Shared project deleted')
    const abort = new AbortController()
    const turn = new AbortController()
    const { promise: done, resolve: finish } = Promise.withResolvers<void>()
    const flight = { abort, turn, turnIdle: false, done }
    flights.set(taskId, flight)
    let started = false
    try {
      /** Recheck local scope and committed task state before each model/tool action. */
      const admit = (): Promise<void> =>
        serial(async (): Promise<void> => {
          await refresh()
          const state = resources.readTask(taskId)
          if (!connected || deleted(state.projectId) || state.version !== piTask.version || state.attempt !== piTask.attempt || abort.signal.aborted || state.owner_device_id !== options.deviceId)
            throw new Error('Pi action admission refused')
        })
      await admit()
      started = true
      await options.agentExecutor(piTask, abort.signal, admit, {
        signal: turn.signal,
        onIdle: (): void => {
          flight.turnIdle = true
          wake()
        },
      })
      if (connected)
        await serial(async (): Promise<void> => {
          wake()
        })
    } catch (error: unknown) {
      if (!started)
        await serial(async () => {
          await resources.updateTask(taskId, (saved) => (saved.version !== piTask.version || saved.attempt !== piTask.attempt ? saved : { ...stopChildren(saved, 'paused'), phase: 'paused' }))
        })
      if (started)
        await serial(async (): Promise<void> => {
          await resources.updateTask(taskId, (state): TaskState =>
            state.version !== piTask.version || state.attempt !== piTask.attempt
              ? state
              : {
                  ...state,
                  phase:
                    (state.agent?.browser?.status === 'waiting_human' || state.children.some((child) => child.phase === 'waiting' && child.work?.browser?.status === 'waiting_human')) &&
                    !taskTerminal(state.phase)
                      ? 'waiting'
                      : hasUnknownPiEffects(state)
                        ? 'requires_review'
                        : taskTerminal(state.phase)
                          ? state.phase
                          : 'paused',
                },
          )
          if (connected) wake()
        })
      throw error
    } finally {
      flights.delete(taskId)
      finish()
      wake()
    }
  }
  let scheduled = false
  const wake = (): void => {
    if (closed || !connected) return
    actorActivations(resources.scope).notify()
    if (scheduled) return
    scheduled = true
    setImmediate((): void => {
      scheduled = false
      void serial(advanceConversations)
        .then(async (): Promise<void> => {
          if (!connected) return
          driver.request()
          const actors = actorActivations(resources.scope).taskIds()
          await Promise.allSettled(
            resources
              .taskSummaries()
              .filter(
                (row) =>
                  !flights.has(row.taskId) &&
                  (row.phase === 'running' ||
                    (actors.has(row.taskId) &&
                      resources
                        .readTask(row.taskId)
                        .children.some((child) => ['ready', 'running'].includes(child.phase) && !['waiting_children', 'waiting_human'].includes(child.work?.agent.status ?? '')))),
              )
              .map((row) => step(row.taskId)),
          )
        })
        .catch((): void => {})
    })
  }
  /** Shared persistence and wakeup; only internal Team admission uses its larger budget. */
  const send = (sessionId: string, value: InboxSend, team: boolean): Promise<InboxReceipt> =>
    serial(async (): Promise<InboxReceipt> => {
      await options.verify()
      const identity = resources.conversations.identities().find((row) => row.id === sessionId)
      if (!identity) throw new Error('Unknown Session')
      const conversation = resources.conversations.find(identity.rootTaskId)!
      const task = resources.readTask(conversation.latestTaskId)
      const incoming = parseDto(team ? TeamInboxSendSchema : InboxSendSchema, value)
      if (conversation.turns.some((input) => input.id === incoming.id || input.requestId === incoming.requestId))
        return inboxReceipt(appendInbox(conversation, task, incoming, resources.revision()).message)
      if (!connected || deleted(task.projectId) || task.owner_device_id !== options.deviceId || !task.agent) throw new Error('Session unavailable')
      if (resources.conversations.catalog().entries.some((row) => row.id === sessionId && row.archived)) throw new Error('Session archived')
      const input = (team ? prepareTeamInboxSend : prepareInboxSend)(resources, task, incoming)
      if (flights.get(task.taskId)?.maintenance) throw new LocalOperationError('模型维护中，请稍后重试；输入尚未接纳。')
      let inserted = false
      let message: import('@workspace/shared').ConversationTurn | undefined
      await resources.conversations.update(sessionId, (state) => {
        const result = appendInbox(state, task, input, resources.revision())
        message = result.message
        inserted = result.inserted
        if (input.source.kind === 'goal' && !goals.valid(state, result.message)) throw new Error('Goal reservation is no longer valid')
        return state
      })
      goals.compete(resources.conversations.find(task.taskId)!)
      if (inserted && input.wakeup) wake()
      return inboxReceipt(message!)
    })
  const driver = createGoalDriver(
    resources,
    (id) => !flights.has(id) || flights.get(id)!.turnIdle,
    () => connected && !closed,
    (id, input) => api.send(id, input),
  )
  goals.notify = wake
  const api: TaskController = {
    maintain: (taskId, action, purpose) =>
      serial(async () => {
        await options.verify()
        return { work: maintenance(resources.readTask(taskId), action, purpose) }
      }).then(({ work }) => work),
    subagents: subagentHost(resources),
    wake,
    send: (sessionId, value) => send(sessionId, value, false),
    sendTeam: (sessionId, value) => send(sessionId, value, true),
    /** A remembered projection is unconfirmed after expiry or explicit loss of the connection. */
    confirmed: (): boolean => !closed && connected,
    /** Read committed service status; a submitted stop is never displayed as stopped. */
    view: (taskId): Promise<TaskView> =>
      serial(async (): Promise<TaskView> => {
        await options.verify()
        return observe(taskId)
      }),
    /** Explicitly create a new local task with fresh local permissions; linked history grants no capabilities. */
    create: (projectId, agent, forkId, worktree, sessionId): Promise<CreatedTask> =>
      serial(async (): Promise<CreatedTask> => {
        await options.verify()
        if (!resources.projectSnapshot(projectId)) throw new Error('Local project required')
        if (forkId && sessionId) throw new Error('sessionId 与 forkId 不能同时指定。')
        const id = sessionId ?? forkId
        const entry = id ? resources.conversations.catalog().entries.find((row) => row.id === id && row.projectId === projectId) : undefined
        const session = entry ? resources.conversations.find(entry.rootTaskId) : undefined
        if (id && (!entry || entry.archived || !session || session.ownerDeviceId !== options.deviceId)) throw new Error('会话不可用，请核对工作区和归档状态。')
        const branchId = forkId ?? (entry?.source ? entry.id : undefined)
        const head = { version: resources.revision() }
        if (agent.mode === 'real') {
          if (!agent.confirmModelSend) throw new Error('Explicit per-task model consent required')
          await resources.models.prepare(agent.model)
          resources.runtimeKey(resources.scope, projectId, agent.model)
        }
        const chat = agent.chatInputId ? readChatSubmission(resources, projectId, agent.chatInputId, id ?? 'new', agent.prompt) : undefined
        const chatContext = agent.chatInputId ? buildChatContext(resources, projectId, agent.chatInputId, agent.mode, agent.model) : undefined
        const existing = branchId ? undefined : session ? resources.findTask(session.rootTaskId) : chat ? resources.findTask(chat.saved.taskId) : undefined
        if (session && !branchId && chat && chat.saved.taskId !== session.rootTaskId) throw new Error('Submission session identity changed')
        if (session && !branchId && !existing && session.turns.length) throw new Error('此会话已经受理输入，请打开原会话。')
        if (existing?.agent && (existing.agent.chatInputId !== agent.chatInputId || existing.agent.mode !== agent.mode || resources.readArtifact(projectId, existing.agent.prompt) !== agent.prompt))
          throw new Error('Submission task mismatch')
        if (existing?.agent && existing.phase !== 'ready' && !resources.conversations.find(existing.taskId)?.pendingWorktree) return { taskId: existing.taskId, projectId }
        if (chat) admitChatImages(resources, projectId, chat.document)
        const planMode = parsePlanCommand(chat?.document.parts ?? agent.prompt)
        const hasAttachments = !!chat && (chat.document.attachments.length > 0 || chat.document.parts.some((part) => part.kind !== 'text'))
        if (planMode && !planMode.active && hasAttachments) throw new LocalOperationError('/plan off 不能携带附件；输入已保留。')
        const modeOnly = planMode && !planMode.message && !hasAttachments
        let state = branchId
          ? await createForkTask(resources, projectId, branchId, agent, head.version)
          : session
            ? await resources.createTurnTask({
                taskId: session.rootTaskId,
                projectId,
                owner_device_id: options.deviceId,
                conversation: { id: session.id, turnId: session.firstTurnId, history: [] },
                version: 1,
                attempt: 1,
                revision: 0,
                sequence: 0,
                generation: resources.scope.generation,
                phase: 'ready',
                children: [],
                tools: [],
                messages: [],
                usage: { requests: 0, outputTokens: 0 },
                control: { project_version: head.version, question_id: null, in_flight: false, receipts: [] },
              })
            : await resources.createTask({
                ...resources.scope,
                expectedRevision: resources.revision(),
                projectId,
                ...(chat ? { taskId: chat.saved.taskId } : {}),
                control: { project_version: head.version, question_id: null, in_flight: false, receipts: [] },
              })
        if (!branchId && !state.agent) {
          const prompt = resources.writeArtifact({ ...resources.scope, projectId }, Buffer.from(agent.prompt))
          state = await resources.updateTask(state.taskId, (saved): TaskState => initializeTaskAgent(resources, saved, agent, prompt, chatContext, !!modeOnly))
        }
        if (state.agent) {
          const conversation = await resources.conversations.ensure(state)
          if (session && !branchId) {
            await resources.conversations.editCatalog((catalog) => {
              const metadata = catalog.entries.find((row) => row.id === session.id)!
              if (metadata.titleSource === 'default') metadata.title = agent.prompt.replace(/\s+/g, ' ').trim().slice(0, 48)
              return catalog
            })
            if (conversation.held && !conversation.pendingWorktree) await resources.conversations.update(conversation.id, (saved) => ({ ...saved, held: false }))
          }
          if (planMode && state.phase === 'ready') await resources.conversations.update(conversation.id, (saved) => ({ ...saved, plan: selectPlanMode(saved.plan, planMode.active, false) }))
          if (worktree || conversation.pendingWorktree) {
            if (!worktree) throw new LocalOperationError('此输入的 Worktree 尚未准备完成，请重新选择工作区并发送。')
            await operationApprovals(resources).initialize(state, state.agent.sessionId, false)
            if (!conversation.worktree) {
              const cwd = conversation.pendingWorktree
                ? (conversation.cwd ?? resources.workspace.processPolicy(projectId, state.taskId, state.agent.sessionId, worktree.repository).cwd)
                : resources.workspace.cwd(projectId, state.taskId, state.agent.sessionId)
              await resources.conversations.update(conversation.id, (saved) => ({ ...saved, cwd, pendingWorktree: worktree, held: true }))
              if (!resources.worktrees) throw new LocalOperationError('Worktree 执行宿主不可用。')
              const plan = await resources.worktrees.prepare(state.taskId, worktree, new AbortController().signal)
              await plan.execute()
            } else if (conversation.pendingWorktree && canonicalJson(conversation.pendingWorktree) !== canonicalJson(worktree)) {
              throw new LocalOperationError('已创建的 Worktree 与重试选择不同，请核对原会话工作区。')
            }
            if (!resources.worktrees || (await resources.worktrees.inspect(state.taskId)).status !== 'ready') throw new LocalOperationError('已创建的 Worktree 无法核验，请先显式恢复检出。')
            await resources.conversations.update(conversation.id, (saved) => ({ ...saved, pendingWorktree: undefined, held: false }))
            if (state.phase !== 'ready') state = await resources.updateTask(state.taskId, (saved) => ({ ...saved, phase: 'ready' }))
          }
          if (modeOnly && state.phase === 'ready') {
            await resources.updateTask(state.taskId, (saved) => ({ ...saved, phase: 'completed' }))
            return { taskId: state.taskId, projectId: state.projectId }
          }
          if (state.phase === 'ready' && !conversation.turns.some((input) => input.taskId === state.taskId)) {
            const input = prepareInboxSend(resources, state, {
              id: conversation.firstTurnId,
              requestId: agent.chatInputId ?? conversation.firstTurnId,
              source: { kind: 'user' },
              content: chat ? [...chat.document.parts, ...chat.document.attachments.flatMap((item) => (item.file ? [item.file] : []))] : [{ kind: 'text', text: agent.prompt }],
              target: planMode ? 'next-step' : 'next-turn',
              wakeup: true,
              ...(agent.chatInputId ? { chatInputId: agent.chatInputId } : {}),
            })
            await resources.conversations.update(conversation.id, (saved) => {
              const { message } = appendInbox(saved, state, input, head.version)
              message.taskId = state.taskId
              message.status = 'processing'
              message.claimedAt = Date.now()
              message.step = { taskId: state.taskId, version: state.version, attempt: state.attempt }
              return saved
            })
            if (!state.conversation) state = await resources.updateTask(state.taskId, (saved) => ({ ...saved, conversation: { id: conversation.id, turnId: conversation.firstTurnId, history: [] } }))
          }
        }
        // A retried branch submission may outlive its first execution; never register or reconnect it again.
        if (branchId && state.phase !== 'ready') return { taskId: state.taskId, projectId: state.projectId }
        if (state.agent && state.phase === 'ready') await resources.updateTask(state.taskId, (saved) => ({ ...saved, phase: 'running' }))
        wake()
        return { taskId: state.taskId, projectId: state.projectId }
      }),
    submit: (command, retain = false): Promise<TaskReceipt> =>
      serial(async (): Promise<TaskReceipt> => {
        await options.verify()
        if (command.action.kind === 'submit_turn' && flights.get(command.task_id)?.maintenance) throw new LocalOperationError('模型维护中，请稍后重试；输入已保留。')
        const text = 'text' in command.action ? command.action.text : ''
        if (!safeCommandText(text)) throw new Error('Sensitive command input')
        const conversation = isConversationAction(command.action) || command.action.kind === 'submit_form' ? resources.conversations.find(command.task_id) : undefined
        const previous = conversation?.receipts.find((row) => row.command.command_id === command.command_id)
        if (previous) {
          if (!isTaskCommandRetry(previous.command, command)) throw new Error('Command id reused')
          if (!retain) await resources.conversations.forget(command.command_id, previous.result.status === 'rejected')
          return previous
        }
        if (command.action.kind === 'submit_turn' && command.action.chatInputId) {
          const task = resources.readTask(command.task_id)
          const { document } = readChatSubmission(resources, task.projectId, command.action.chatInputId, conversation?.id, command.action.text)
          admitChatImages(resources, task.projectId, document)
          buildChatContext(resources, task.projectId, command.action.chatInputId, task.agent?.mode, task.agent?.model)
        }
        const pending = await resources.conversations.remember(command)
        const accepted = resources.conversations.find(pending.task_id)?.receipts.find((row) => row.command.command_id === pending.command_id)
        await receive(pending)
        const state = resources.readTask(pending.task_id)
        const receipt =
          resources.conversations.find(state.taskId)?.receipts.find((row) => row.command.command_id === pending.command_id) ??
          state.control!.receipts.find((row) => row.command.command_id === pending.command_id)
        if (!receipt) throw new Error('Missing durable task receipt')
        // Delivery-only acknowledgement keeps the acceptance revision; a fresh acceptance may wake execution.
        if (receipt.result.status === 'applied' && !accepted && (!receipt.result.messageId || !conversation?.turns.some((input) => input.id === receipt.result.messageId))) wake()
        if (!retain) await resources.conversations.forget(pending.command_id, receipt.result.status === 'rejected')
        return receipt
      }),
    /** Release an outbox intent only after its renderer has actually received the submission receipt. */
    confirmSubmission: (commandId, rejected): Promise<null> =>
      serial(async (): Promise<null> => {
        await resources.conversations.forget(commandId, rejected)
        return null
      }),
    reconnect: (): Promise<TaskView> => serial(reconnect),
    /** Stop admission immediately; finish/preserve an already started execution result at its boundary. */
    disconnect: (): Promise<void> => {
      connected = false
      goals.disarm()
      for (const flight of flights.values()) flight.abort.abort()
      return serial(async (): Promise<void> => {
        await userQuestions(resources).cancel()
        await pause()
      })
    },
    /** Preserve local progress on application exit/profile change; window hiding never calls this. */
    close: (): Promise<void> => {
      if (closed) return Promise.resolve()
      if (closing) return closing
      connected = false
      goals.disarm()
      for (const flight of flights.values()) flight.abort.abort()
      closing = (async (): Promise<void> => {
        await driver.close()
        goals.notify = (): void => {}
        await userQuestions(resources).cancel()
        await serial(pause)
        await Promise.allSettled([...flights.values()].map((flight) => flight.done))
        await actorActivations(resources.scope).dispose()
        await queue.drain()
        actorActivations(resources.scope).detach()
        closed = true
      })().finally((): void => {
        closing = undefined
      })
      return closing
    },
  }
  return api
}
