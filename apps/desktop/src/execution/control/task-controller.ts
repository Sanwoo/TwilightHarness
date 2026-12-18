import type { CreatedTask, CreateWorktree, InboxReceipt, InboxSend, ModelRoute, ModelSelection, PiCreate, TaskCommand, TaskReceipt, TaskState, TaskView } from '@workspace/shared'
import { canonicalJson, createSerialQueue } from '@workspace/shared/common'
import { commandBoundaryRejection, isCompactCommand, isTaskCommandRetry, parsePlanCommand, safeCommandText, selectPlanMode, taskTerminal } from '@workspace/shared/tasks'
import { chatInputContent, isConversationAction } from '@workspace/shared/sessions'
import { operationApprovals } from '../approvals/operation-approvals.ts'
import { createGoalDriver } from '../../automation/goals/goal-driver.ts'
import { goalHost } from '../../automation/goals/goal-host.ts'
import { admitChatInput, buildChatContext, readChatSubmission } from '../../sessions/chat-service.ts'
import { receiveInbox, startInboxTurn } from '../../sessions/inbox-execution.ts'
import { createForkTask } from '../../sessions/session-fork.ts'
import { LocalOperationError } from '../../storage/local-error.ts'
import { actorActivations } from '../agent/actor-activations.ts'
import { transcriptHasImages } from '../agent/context-compaction.ts'
import { compactTaskContext } from '../agent/context-maintenance.ts'
import { receiveSubagentContinuation } from '../agent/managed-subagent-continuation.ts'
import { projectPiActor } from '../agent/pi-actor.ts'
import { hasUnknownPiEffects } from '../agent/pi-recovery.ts'
import { authorizeSubagent, childContinuationReason } from '../agent/subagent-access.ts'
import { SubagentError, subagentHost, verifySubagentResume, type SubagentHost } from '../agent/subagent-host.ts'
import { advanceConversation, receiveConversation } from './conversation-execution.ts'
import { initializeTaskAgent } from './task-agent-initialization.ts'
import { createTaskControlView } from './task-control-view.ts'
import { applyTaskCommand, taskCommandRejection, taskContinuationRejection } from './task-transition.ts'
import { userQuestions } from './user-questions.ts'

import { stopChildren } from '../agent/pi-delegation.ts'

import { modelRouteState, type ModelRouteState } from '../../app/authorization-policy.ts'
import type { ProfileResources } from '../../app/profile-resources.ts'

export interface ConfirmedModelSelection {
  selection: ModelSelection
  route: ModelRoute
  binding?: ModelRouteState
  chatDocument?: string | null
}
export interface TaskController {
  maintain: <T>(taskId: string, action: (task: TaskState, signal: AbortSignal, admit: () => Promise<void>) => Promise<T>, purpose?: 'workspace') => Promise<T>
  subagents: SubagentHost
  wake: () => void
  send: (sessionId: string, input: InboxSend) => Promise<InboxReceipt>
  sendTeam: (sessionId: string, input: InboxSend) => Promise<InboxReceipt>
  confirmed: () => boolean
  view: (taskId?: string) => Promise<TaskView>
  create: (projectId: string, agent: PiCreate, forkId?: string, worktree?: CreateWorktree, sessionId?: string, prepared?: ConfirmedModelSelection) => Promise<CreatedTask>
  submit: (command: TaskCommand, retain?: boolean) => Promise<TaskReceipt>
  confirmSubmission: (commandId: string, rejected: boolean) => Promise<null>
  reconnect: () => Promise<TaskView>
  disconnect: (mode?: 'pause' | 'recover') => Promise<void>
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

/**
 * main 内的任务控制入口：接收用户命令，保存回执，再唤醒由 ProfileController 注入的执行器。
 * applied 仅表示命令已受理，执行进度与最终结果仍从持久状态读取。
 * queue 串行化控制状态变更；flights 跟踪独立执行及取消，不能把整个模型/工具等待放入控制队列。
 */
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
      const conversation = resources.conversations.findById(identity.id)!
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
    const rejected = taskCommandRejection(state, command)
    if (rejected) return rejected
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
      const rejected = taskContinuationRejection(state, command)
      if (rejected) return rejected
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
    const state = resources.readTask(command.task_id)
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
      if (compact && receipt.status === 'applied') {
        const compactScope = { ...resources.scope }
        void maintenance(resources.readTask(state.taskId), (task, signal, admit) =>
          compactTaskContext(resources, task, signal, admit, undefined, undefined, () => resources.assertScope(compactScope)),
        ).catch((): void => {})
      }
      return
    }
    const previous = state.control!.receipts.find((row) => row.command.command_id === command.command_id)
    if (previous) {
      if (canonicalJson(previous.command) !== canonicalJson(command)) throw new Error('Command id reused')
      return
    }
    await options.verify()
    const action = command.action
    if (action.kind === 'continue_child' && state.children.find((row) => row.id === action.childId)?.work?.subagent) {
      await receiveSubagentContinuation(resources, {
        task: state,
        action,
        reason: (saved) => reason(saved, command),
        apply: (saved, decision) =>
          applyTaskCommand(saved, command, {
            ...decision,
            unknownEffects: false,
            settling: !!flights.get(state.taskId) && !flights.get(state.taskId)!.turnIdle,
            childInterrupted: false,
            now: Date.now(),
          }),
      })
      return
    }
    const accepted = action.kind === 'continue_child' ? state.children.find((row) => row.id === action.childId)?.work?.inputs?.find((row) => row.requestId === action.requestId) : undefined
    const actors = actorActivations(resources.scope)
    const child = action.kind === 'continue_child' ? state.children.find((row) => row.id === action.childId) : undefined
    const cold = child?.work && !accepted && reason(state, command) === null && !actors.has(state, child.id)
    const saved = await actors.admit(state, async (reserve) => {
      const reserved = !!cold && reserve(child!.id, child!.work!.parentId, child!.attempt, resources.executionSettings().settings.maxActiveSubagents)
      const capacityRejection = cold && child!.work!.depth > resources.executionSettings().settings.maxDepth ? 'depth_limit_reached' : cold && !reserved ? 'activation_limit_reached' : null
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
      return { state: saved, accepted: saved.control!.receipts.at(-1)?.result.status === 'applied' && action.kind === 'continue_child' ? [action.childId] : [] }
    })
    const sessionId = resources.conversations.find(state.taskId)?.id
    if (saved.control!.receipts.at(-1)?.result.status === 'applied' && action.kind === 'stop' && sessionId) await userQuestions(resources).cancel(sessionId)
    if (command.action.kind === 'continue' && resources.readTask(state.taskId).control!.receipts.at(-1)?.result.status === 'applied') {
      const conversation = resources.conversations.find(state.taskId)
      if (conversation) await resources.conversations.update(conversation.id, (saved) => ({ ...saved, held: false }))
    }
  }
  /** Reconcile durable claims and completion before admitting each independent root. */
  const advanceConversations = async (): Promise<void> => {
    for (const root of active()) await advanceConversation(resources, root, { isTurnIdle: (taskId) => !flights.has(taskId) || !!flights.get(taskId)?.turnIdle, verify: options.verify, wake })
  }
  const reconnect = async (): Promise<TaskView> => {
    resources.assertScope(resources.scope)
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
      const result = await receiveInbox(resources, sessionId, value, {
        team,
        authorize: (task): void => {
          if (!connected || deleted(task.projectId) || task.owner_device_id !== options.deviceId || !task.agent) throw new Error('Session unavailable')
        },
        maintaining: (taskId) => !!flights.get(taskId)?.maintenance,
      })
      if (result.shouldWake) wake()
      return result.receipt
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
    create: (projectId, agent, forkId, worktree, sessionId, prepared): Promise<CreatedTask> =>
      serial(async (): Promise<CreatedTask> => {
        await options.verify()
        if (!resources.projectSnapshot(projectId)) throw new Error('Local project required')
        if (forkId && sessionId) throw new Error('sessionId 与 forkId 不能同时指定。')
        const id = sessionId ?? forkId
        const entry = id ? resources.conversations.catalog().entries.find((row) => row.id === id && row.projectId === projectId) : undefined
        const session = entry ? resources.conversations.findById(entry.id) : undefined
        if (id && (!entry || entry.archived || !session || session.ownerDeviceId !== options.deviceId)) throw new Error('会话不可用，请核对工作区和归档状态。')
        const branchId = forkId ?? (entry?.source ? entry.id : undefined)
        const head = { version: resources.revision() }
        if (agent.mode === 'real') {
          // Main IPC confirms the exact real-model send before calling create(); this mode is not an authority boundary.
          if (prepared) {
            if (canonicalJson(agent.model ?? null) !== canonicalJson(prepared.selection)) throw new LocalOperationError('模型选择与已确认配置不一致。')
            const providers = resources.models.view().providers
            const current = resources.models.resolve(prepared.selection).model
            const expected = prepared.binding ?? modelRouteState(providers, prepared.route)
            if (canonicalJson(modelRouteState(providers, current)) !== canonicalJson(expected)) throw new LocalOperationError('Model endpoint changed during confirmation')
          } else await resources.models.prepare(agent.model)
          await resources.runtimeKey(resources.scope, projectId, agent.model)
        }
        const chat = agent.chatInputId ? readChatSubmission(resources, projectId, agent.chatInputId, id ?? 'new', agent.prompt) : undefined
        if (prepared?.chatDocument !== undefined && (prepared.chatDocument ?? null) !== (chat ? canonicalJson(chat.document) : null))
          throw new LocalOperationError('会话结构化输入上下文已变化，请刷新后重新确认。')
        const existing = branchId ? undefined : session ? resources.findTask(session.rootTaskId) : chat ? resources.findTask(chat.taskId) : undefined
        if (session && !branchId && chat && chat.taskId !== session.rootTaskId) throw new Error('Submission session identity changed')
        if (session && !branchId && !existing && session.turns.length) throw new Error('此会话已经受理输入，请打开原会话。')
        if (existing?.agent && (existing.agent.chatInputId !== agent.chatInputId || existing.agent.mode !== agent.mode || resources.readArtifact(projectId, existing.agent.prompt) !== agent.prompt))
          throw new Error('Submission task mismatch')
        if (existing?.agent && existing.phase !== 'ready' && !resources.conversations.find(existing.taskId)?.pendingWorktree) {
          if (chat) buildChatContext(resources, chat, agent.mode, agent.model)
          return { taskId: existing.taskId, projectId }
        }
        const chatContext = chat ? admitChatInput(resources, chat, agent.mode, agent.model) : undefined
        const planMode = parsePlanCommand(chat?.document.parts ?? agent.prompt)
        const hasAttachments = !!chat && (chat.document.attachments.length > 0 || chat.document.parts.some((part) => part.kind !== 'text'))
        if (planMode && !planMode.active && hasAttachments) throw new LocalOperationError('/plan off 不能携带附件；输入已保留。')
        const modeOnly = planMode && !planMode.message && !hasAttachments
        let state = branchId
          ? await createForkTask(resources, projectId, branchId, agent, head.version, chatContext)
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
                ...(chat ? { taskId: chat.taskId } : {}),
                control: { project_version: head.version, question_id: null, in_flight: false, receipts: [] },
              })
        if (!branchId && !state.agent) {
          const prompt = resources.writeArtifact({ ...resources.scope, projectId }, Buffer.from(agent.prompt))
          state = await resources.updateTask(state.taskId, (saved): TaskState => initializeTaskAgent(resources, saved, agent, prompt, chatContext, !!modeOnly))
        } else if (agent.mode === 'real' && state.agent && state.phase === 'ready') {
          const selection = agent.model ?? resources.models.view().selection
          if (selection && canonicalJson(state.agent.model ?? null) !== canonicalJson(selection)) {
            if (!resources.models.resolve(selection).model.input.includes('image') && transcriptHasImages(resources, projectPiActor(state, { kind: 'main' })))
              throw new LocalOperationError('MODEL_IMAGE_UNSUPPORTED: 当前上下文包含图片，请选择支持图片的模型。')
            state = await resources.updateTask(state.taskId, (saved): TaskState => ({ ...saved, agent: { ...saved.agent!, model: selection } }))
          }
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
          if (state.phase === 'ready') {
            const started = await startInboxTurn(
              resources,
              state,
              {
                id: conversation.firstTurnId,
                requestId: agent.chatInputId ?? conversation.firstTurnId,
                source: { kind: 'user' },
                content: chat ? chatInputContent(chat.document) : [{ kind: 'text', text: agent.prompt }],
                target: planMode ? 'next-step' : 'next-turn',
                wakeup: true,
                ...(agent.chatInputId ? { chatInputId: agent.chatInputId } : {}),
              },
              head.version,
            )
            if (started && !state.conversation)
              state = await resources.updateTask(state.taskId, (saved) => ({ ...saved, conversation: { id: conversation.id, turnId: conversation.firstTurnId, history: [] } }))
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
          const chat = readChatSubmission(resources, task.projectId, command.action.chatInputId, conversation?.id, command.action.text)
          admitChatInput(resources, chat, task.agent?.mode, task.agent?.model)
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
    disconnect: (mode = 'pause'): Promise<void> => {
      connected = false
      goals.disarm()
      for (const flight of flights.values()) flight.abort.abort()
      return serial(async (): Promise<void> => {
        // Recovery reconciles frozen files after Runtime stops; it cannot persist a pause first.
        if (mode === 'recover') return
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
