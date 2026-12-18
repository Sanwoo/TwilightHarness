import type { TaskInput, TaskState } from '@workspace/shared/tasks'
import { questionAnswerRejection, safeCommandText } from '@workspace/shared/tasks'
import type { ChatDocument } from '@workspace/shared/sessions'
import { canonicalJson } from '@workspace/shared/common'
import {
  goalAutomationConfirmation,
  modelRouteState,
  modelSummary,
  realModelAnswerConfirmation,
  realModelChildConfirmation,
  realModelTurnConfirmation,
  realModelWakeConfirmation,
  type TrustedConfirmationRequest,
} from '../../app/authorization-policy.ts'
import { LocalOperationError } from '../../storage/local-error.ts'
import { readChatSubmission, validateChatDraft } from '../../sessions/chat-service.ts'
import type { ProfileResources } from '../../app/profile-resources.ts'

const chatContextSummary = (document: ChatDocument): string[] => [
  ...document.parts.flatMap((part): string[] => {
    if (part.kind === 'text') return []
    if (part.kind === 'file') return [`文件引用：${part.label}（版本 ${part.version}${part.mediaType ? `，类型 ${part.mediaType}` : ''}，${part.bytes ?? 0} 字节）`]
    if (part.kind === 'folder') return [`文件夹引用：${part.label}（${part.files.length} 个文件：${part.files.map((file) => file.label).join('、') || '无'}）`]
    return [`历史会话引用：${part.label}（任务 ${part.taskId}，版本 ${part.version}，尝试 ${part.attempt}）`]
  }),
  ...document.attachments.map((item): string => `附件：${item.name}${item.file ? `（${item.file.mediaType ?? '文本'}，${item.file.bytes ?? 0} 字节）` : `（状态 ${item.state}）`}`),
]

interface RealModelTurnBinding {
  request: TrustedConfirmationRequest
  binding: string
}

type SendTaskCommandInput = TaskInput<'sendTaskCommand'>
type ManageGoalAction = Extract<SendTaskCommandInput['command']['action'], { kind: 'manage_goal' }>

const realModelConversation = (resources: Pick<ProfileResources, 'findTask' | 'conversations'>, task: TaskState) => {
  const conversation = (task.conversation?.id ? resources.conversations.findById(task.conversation.id) : undefined) ?? resources.conversations.find(task.taskId)
  const root = conversation ? resources.findTask(conversation.rootTaskId) : task
  const latest = conversation ? (resources.findTask(conversation.latestTaskId) ?? task) : task
  return { conversation, root, latest, conversationId: conversation?.id ?? task.conversation?.id ?? task.taskId }
}

const realModelRoute = (resources: ProfileResources, selection: Parameters<ProfileResources['models']['planSelection']>[0]) => {
  const planned = resources.models.planSelection(selection)
  const providers = resources.models.view().providers
  return { planned, providers, routeState: modelRouteState(providers, planned.route) }
}

export const realModelChatContext = (resources: ProfileResources, projectId: string, chatInputId: string, conversationId: string, text: string) => {
  const chat = readChatSubmission(resources, projectId, chatInputId, conversationId, text)
  const validated = validateChatDraft(resources, projectId, chat.document)
  if (validated.issues.length) throw new LocalOperationError(validated.issues[0])
  return { chatInputId, contextSummary: chatContextSummary(validated.document), document: canonicalJson(validated.document) }
}

const inspectRealModelGoal = (resources: ProfileResources, input: SendTaskCommandInput, action: ManageGoalAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task) return null
  const { conversation, root, latest, conversationId } = realModelConversation(resources, task)
  if ((root?.agent?.mode ?? task.agent?.mode) !== 'real') return null
  const change = action.change
  if (change.operation !== 'create' && change.operation !== 'resume' && change.operation !== 'edit') return null
  const current = conversation?.goal
  if (change.operation === 'create' && current && current.phase !== 'complete') return null
  if ((change.operation === 'resume' || change.operation === 'edit') && !current) return null
  if (change.operation === 'resume' && (current!.phase === 'complete' || current!.roundsStarted >= current!.maxGoalRounds)) return null
  if (change.operation === 'edit' && current!.phase !== 'active') return null
  const project = resources.projectSnapshot(task.projectId)
  if (!project) throw new LocalOperationError('Local project required')
  if (!project.permissions.modelSend) throw new LocalOperationError('Model send is not authorized')
  const { routeState } = realModelRoute(resources, latest.agent?.model ?? task.agent?.model)
  const objective = change.operation === 'create' ? change.objective : change.operation === 'edit' ? (change.objective ?? current!.objective) : current!.objective
  const maxGoalRounds = change.operation === 'create' ? (change.maxGoalRounds ?? 256) : ((change.operation === 'edit' ? change.maxGoalRounds : undefined) ?? current!.maxGoalRounds)
  const sessionId = latest.agent?.sessionId ?? task.agent?.sessionId
  const request = goalAutomationConfirmation({
    project: { id: project.id, name: project.name },
    conversationId,
    ...(sessionId ? { sessionId } : {}),
    operation: change.operation,
    objective,
    ...(change.operation === 'edit' && current && current.objective !== objective ? { previousObjective: current.objective } : {}),
    maxGoalRounds,
    route: routeState,
  })
  return {
    request,
    binding: canonicalJson({
      kind: 'goal-automation',
      conversationId,
      taskId: latest.taskId,
      taskVersion: latest.version,
      operation: change.operation,
      current: current
        ? { id: current.id, revision: current.revision, objective: current.objective, phase: current.phase, maxGoalRounds: current.maxGoalRounds, roundsStarted: current.roundsStarted }
        : null,
      objective,
      maxGoalRounds,
      routeState,
    }),
  }
}

type TaskCommandAction = SendTaskCommandInput['command']['action']
type ContinueChildAction = Extract<TaskCommandAction, { kind: 'continue_child' }>
type SubmitFormAction = Extract<TaskCommandAction, { kind: 'submit_form' }>
type RetryChildAction = Extract<TaskCommandAction, { kind: 'cancel_child' | 'retry_child' }>
type ContinueAction = Extract<TaskCommandAction, { kind: 'continue' }>
type ResumeQueueAction = Extract<TaskCommandAction, { kind: 'resume_queue' }>
type SteerTurnAction = Extract<TaskCommandAction, { kind: 'steer_turn' }>

const realModelRouteBinding = (resources: ProfileResources, selection: Parameters<ProfileResources['models']['planSelection']>[0]) => {
  const { planned, providers, routeState } = realModelRoute(resources, selection)
  return { model: `${planned.route.provider}/${planned.route.id}`, baseURL: planned.route.baseURL, summary: modelSummary(providers, planned.route), routeState }
}

const realModelSendProject = (resources: ProfileResources, task: TaskState) => {
  const project = resources.projectSnapshot(task.projectId)
  if (!project) throw new LocalOperationError('Local project required')
  if (!project.permissions.modelSend || !task.authorization?.modelSend) throw new LocalOperationError('Model send is not authorized')
  return project
}

const inspectRealModelTurn = (resources: ProfileResources, input: SendTaskCommandInput): RealModelTurnBinding | null => {
  const action = input.command.action
  if (action.kind !== 'submit_turn' && action.kind !== 'edit_turn') return null
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task) return null
  const { conversation, root, latest, conversationId } = realModelConversation(resources, task)
  if ((root?.agent?.mode ?? task.agent?.mode) !== 'real') return null
  const project = resources.projectSnapshot(task.projectId)
  if (!project) throw new LocalOperationError('Local project required')
  if (!project.permissions.modelSend) throw new LocalOperationError('Model send is not authorized')
  const { planned, providers, routeState } = realModelRoute(resources, latest.agent?.model ?? task.agent?.model)
  const chatContext = action.kind === 'submit_turn' && action.chatInputId ? realModelChatContext(resources, task.projectId, action.chatInputId, conversationId, action.text) : null
  const contextSummary = chatContext?.contextSummary
  const targetTurn = action.kind === 'edit_turn' ? conversation?.turns.find((turn) => turn.id === action.turn_id) : undefined
  const previousText = targetTurn?.text
  const request = realModelTurnConfirmation({
    project: { id: project.id, name: project.name },
    conversationId,
    taskId: latest.taskId,
    model: `${planned.route.provider}/${planned.route.id}`,
    baseURL: planned.route.baseURL,
    summary: modelSummary(providers, planned.route),
    prompt: action.text,
    ...(previousText !== undefined ? { previousText } : {}),
    ...(contextSummary?.length ? { contextSummary } : {}),
    edit: action.kind === 'edit_turn',
  })
  return {
    request,
    binding: canonicalJson({
      conversationId,
      taskId: latest.taskId,
      edit: action.kind === 'edit_turn',
      prompt: action.text,
      previousText: previousText ?? null,
      chatInputId: action.kind === 'submit_turn' ? (action.chatInputId ?? null) : null,
      contextSummary: contextSummary ?? null,
      chatDocument: chatContext?.document ?? null,
      turn: targetTurn ?? null,
      routeState,
    }),
  }
}

const inspectRealModelChild = (resources: ProfileResources, input: SendTaskCommandInput, action: ContinueChildAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task?.agent) return null
  const child = task.children.find((row) => row.id === action.childId)
  if (!child?.work || child.version !== task.version || child.attempt !== action.childAttempt || task.attempt !== action.parentAttempt) return null
  if (child.work.agent.mode !== 'real') return null
  const project = realModelSendProject(resources, task)
  const { latest, conversationId } = realModelConversation(resources, task)
  const route = realModelRouteBinding(resources, child.work.agent.model ?? latest.agent?.model ?? task.agent.model)
  const request = realModelChildConfirmation({
    project: { id: project.id, name: project.name },
    conversationId,
    taskId: task.taskId,
    child: { id: child.id, attempt: child.attempt, role: child.work.role, goal: child.work.goal },
    requestId: action.requestId,
    delivery: action.delivery,
    prompt: action.text,
    model: route.model,
    baseURL: route.baseURL,
    summary: route.summary,
  })
  return {
    request,
    binding: canonicalJson({
      action: 'continue_child',
      conversationId,
      taskId: task.taskId,
      taskVersion: task.version,
      taskAttempt: task.attempt,
      latestTaskId: latest.taskId,
      latestTaskVersion: latest.version,
      child: {
        id: child.id,
        attempt: child.attempt,
        version: child.version,
        phase: child.phase,
        role: child.work.role,
        goal: child.work.goal,
        sessionId: child.work.agent.sessionId,
        model: child.work.agent.model ?? null,
      },
      requestId: action.requestId,
      delivery: action.delivery,
      text: action.text,
      routeState: route.routeState,
    }),
  }
}

const inspectRealModelAnswer = (resources: ProfileResources, input: SendTaskCommandInput, action: SubmitFormAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task) return null
  const conversation = resources.conversations.find(task.taskId)
  if (!conversation) return null
  const question = conversation.questions?.find((row) => row.questionId === action.form)
  if (
    !question ||
    question.sessionId !== conversation.id ||
    action.sessionId !== conversation.id ||
    action.task !== question.taskId ||
    action.version !== question.version ||
    (question.status !== 'open' && question.status !== 'pending')
  )
    return null
  const questionTask = resources.findTask(question.taskId)
  if (!questionTask || questionTask.version !== question.version || questionTask.projectId !== task.projectId) return null
  const root = resources.findTask(conversation.rootTaskId) ?? questionTask
  if ((questionTask.agent?.mode ?? root.agent?.mode ?? task.agent?.mode) !== 'real') return null
  if (questionAnswerRejection(question.questions, action.values) || action.values.answers.some((item) => !!item.custom && !safeCommandText(item.custom))) return null
  const project = realModelSendProject(resources, questionTask)
  const latest = resources.findTask(conversation.latestTaskId) ?? questionTask
  const route = realModelRouteBinding(resources, latest.agent?.model ?? questionTask.agent?.model ?? task.agent?.model)
  const request = realModelAnswerConfirmation({
    project: { id: project.id, name: project.name },
    conversationId: conversation.id,
    taskId: question.taskId,
    latestTaskId: latest.taskId,
    question: { id: question.questionId, tool: question.tool, status: question.status, items: question.questions },
    answer: action.values,
    model: route.model,
    baseURL: route.baseURL,
    summary: route.summary,
  })
  return {
    request,
    binding: canonicalJson({
      action: 'submit_form',
      conversationId: conversation.id,
      conversationRevision: conversation.revision,
      commandTaskId: task.taskId,
      question: { id: question.questionId, taskId: question.taskId, version: question.version, status: question.status, tool: question.tool, questions: question.questions },
      latestTaskId: latest.taskId,
      latestTaskVersion: latest.version,
      latestTaskAttempt: latest.attempt,
      latestPhase: latest.phase,
      answer: action.values,
      routeState: route.routeState,
    }),
  }
}

const inspectRealModelChildRetry = (resources: ProfileResources, input: SendTaskCommandInput, action: RetryChildAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task?.agent) return null
  const child = task.children.find((row) => row.id === action.childId)
  if (!child?.work || child.version !== task.version) return null
  if (action.childAttempt !== undefined && action.childAttempt !== child.attempt) return null
  if (action.parentAttempt !== undefined && action.parentAttempt !== task.attempt) return null
  if (child.work.subagent || child.work.role === 'browser') return null
  if (!['requires_review', 'cancelled', 'paused'].includes(child.phase)) return null
  if (task.tools.some((tool) => !tool.result && (!tool.actorId || tool.actorId === child.id))) return null
  if (child.work.agent.mode !== 'real') return null
  const project = realModelSendProject(resources, task)
  const { latest, conversationId } = realModelConversation(resources, task)
  const route = realModelRouteBinding(resources, child.work.agent.model ?? latest.agent?.model ?? task.agent.model)
  const request = realModelWakeConfirmation({
    project: { id: project.id, name: project.name },
    conversationId,
    taskId: task.taskId,
    operation: 'retry_child',
    model: route.model,
    baseURL: route.baseURL,
    summary: route.summary,
    child: { id: child.id, attempt: child.attempt, role: child.work.role, goal: child.work.goal },
  })
  return {
    request,
    binding: canonicalJson({
      action: 'retry_child',
      conversationId,
      taskId: task.taskId,
      taskVersion: task.version,
      taskAttempt: task.attempt,
      latestTaskId: latest.taskId,
      latestTaskVersion: latest.version,
      child: {
        id: child.id,
        attempt: child.attempt,
        version: child.version,
        phase: child.phase,
        role: child.work.role,
        goal: child.work.goal,
        sessionId: child.work.agent.sessionId,
        model: child.work.agent.model ?? null,
      },
      routeState: route.routeState,
    }),
  }
}

const inspectRealModelContinue = (resources: ProfileResources, input: SendTaskCommandInput, action: ContinueAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task?.agent) return null
  if (task.phase !== 'paused' && task.phase !== 'ready') return null
  const { conversation, root, latest, conversationId } = realModelConversation(resources, task)
  if ((root?.agent?.mode ?? task.agent.mode) !== 'real') return null
  const project = realModelSendProject(resources, task)
  const route = realModelRouteBinding(resources, latest.agent?.model ?? task.agent.model)
  const waiting = (conversation?.turns ?? []).filter((turn) => turn.status === 'waiting' && turn.wakeup)
  const turns = waiting.map((turn) => ({ id: turn.id, source: turn.source.kind, target: turn.target, text: turn.text }))
  const request = realModelWakeConfirmation({
    project: { id: project.id, name: project.name },
    conversationId,
    taskId: task.taskId,
    operation: 'continue',
    model: route.model,
    baseURL: route.baseURL,
    summary: route.summary,
    ...(turns.length ? { turns } : {}),
    ...(task.agent.pendingInputs.length ? { pendingInputs: task.agent.pendingInputs.length } : {}),
  })
  return {
    request,
    binding: canonicalJson({
      action: 'continue',
      projectVersion: action.project_version,
      conversationId,
      taskId: task.taskId,
      taskVersion: task.version,
      taskRevision: task.revision,
      taskAttempt: task.attempt,
      taskPhase: task.phase,
      latestTaskId: latest.taskId,
      latestTaskVersion: latest.version,
      latestTaskAttempt: latest.attempt,
      latestPhase: latest.phase,
      pendingInputs: task.agent.pendingInputs,
      queue: waiting,
      routeState: route.routeState,
    }),
  }
}

const inspectRealModelResumeQueue = (resources: ProfileResources, input: SendTaskCommandInput, action: ResumeQueueAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task?.agent) return null
  const conversation = resources.conversations.find(task.taskId)
  if (!conversation) return null
  const root = resources.findTask(conversation.rootTaskId) ?? task
  const latest = resources.findTask(conversation.latestTaskId) ?? task
  if ((root.agent?.mode ?? latest.agent?.mode ?? task.agent.mode) !== 'real') return null
  if (!['completed', 'cancelled'].includes(latest.phase)) return null
  const waiting = conversation.turns.filter((turn) => turn.status === 'waiting' && turn.wakeup)
  if (!waiting.length) return null
  const project = realModelSendProject(resources, task)
  const route = realModelRouteBinding(resources, latest.agent?.model ?? task.agent.model)
  const turns = waiting.map((turn) => ({ id: turn.id, source: turn.source.kind, target: turn.target, text: turn.text }))
  const request = realModelWakeConfirmation({
    project: { id: project.id, name: project.name },
    conversationId: conversation.id,
    taskId: latest.taskId,
    operation: 'resume_queue',
    model: route.model,
    baseURL: route.baseURL,
    summary: route.summary,
    turns,
  })
  return {
    request,
    binding: canonicalJson({
      action: 'resume_queue',
      projectVersion: action.project_version,
      conversationId: conversation.id,
      conversationRevision: conversation.revision,
      taskId: task.taskId,
      latestTaskId: latest.taskId,
      latestTaskVersion: latest.version,
      latestTaskAttempt: latest.attempt,
      latestPhase: latest.phase,
      queue: waiting,
      routeState: route.routeState,
    }),
  }
}

const inspectRealModelSteer = (resources: ProfileResources, input: SendTaskCommandInput, action: SteerTurnAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task?.agent) return null
  const conversation = resources.conversations.find(task.taskId)
  if (!conversation) return null
  const turn = conversation.turns.find((row) => row.id === action.turn_id)
  if (!turn || turn.revision !== action.turn_revision || turn.status !== 'waiting' || turn.source.kind !== 'user' || turn.target !== 'next-turn') return null
  const root = resources.findTask(conversation.rootTaskId) ?? task
  const latest = resources.findTask(conversation.latestTaskId) ?? task
  if ((root.agent?.mode ?? latest.agent?.mode ?? task.agent.mode) !== 'real') return null
  if (latest.phase !== 'running' || conversation.held) return null
  const project = realModelSendProject(resources, task)
  const route = realModelRouteBinding(resources, latest.agent?.model ?? task.agent.model)
  const request = realModelWakeConfirmation({
    project: { id: project.id, name: project.name },
    conversationId: conversation.id,
    taskId: latest.taskId,
    operation: 'steer_turn',
    model: route.model,
    baseURL: route.baseURL,
    summary: route.summary,
    turn: { id: turn.id, revision: turn.revision, text: turn.text },
  })
  return {
    request,
    binding: canonicalJson({
      action: 'steer_turn',
      conversationId: conversation.id,
      conversationRevision: conversation.revision,
      taskId: task.taskId,
      latestTaskId: latest.taskId,
      latestTaskVersion: latest.version,
      latestTaskAttempt: latest.attempt,
      latestPhase: latest.phase,
      turn,
      routeState: route.routeState,
    }),
  }
}

export const inspectRealModelCommand = (resources: ProfileResources, input: SendTaskCommandInput): RealModelTurnBinding | null => {
  const action = input.command.action
  if (action.kind === 'manage_goal') return inspectRealModelGoal(resources, input, action)
  if (action.kind === 'submit_turn' || action.kind === 'edit_turn') return inspectRealModelTurn(resources, input)
  if (action.kind === 'continue_child') return inspectRealModelChild(resources, input, action)
  if (action.kind === 'submit_form') return inspectRealModelAnswer(resources, input, action)
  if (action.kind === 'retry_child') return inspectRealModelChildRetry(resources, input, action)
  if (action.kind === 'continue') return inspectRealModelContinue(resources, input, action)
  if (action.kind === 'resume_queue') return inspectRealModelResumeQueue(resources, input, action)
  if (action.kind === 'steer_turn') return inspectRealModelSteer(resources, input, action)
  return null
}
