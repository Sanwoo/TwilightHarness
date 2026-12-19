/**
 * Module: execution/control/real-model-guard/turn
 * Responsibility: submit/edit turn inspect/binding policy.
 * Boundary: read-only inspection of current main state.
 */
import { realModelTurnConfirmation, modelSummary } from '../../../kernel/policy/index.ts'
import { LocalOperationError } from '../../../storage/local-error.ts'
import { canonicalJson, realModelChatContext, realModelConversation, realModelRoute, type RealModelCommandGuardResources, type RealModelTurnBinding, type SendTaskCommandInput } from './shared.ts'

type TurnAction = Extract<SendTaskCommandInput['command']['action'], { kind: 'submit_turn' | 'edit_turn' }>
type GuardTask = NonNullable<ReturnType<RealModelCommandGuardResources['findTask']>>
type GuardConversation = NonNullable<ReturnType<RealModelCommandGuardResources['conversations']['find']>>
type GuardProject = NonNullable<ReturnType<RealModelCommandGuardResources['projectSnapshot']>>
type GuardTurn = GuardConversation['turns'][number]

/** Inspect a real-model submit/edit turn command and bind the prompt, context and route state. */
export const inspectRealModelTurn = (resources: RealModelCommandGuardResources, input: SendTaskCommandInput): RealModelTurnBinding | null => {
  const action = input.command.action
  if (action.kind !== 'submit_turn' && action.kind !== 'edit_turn') return null
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task) return null
  const { conversation, root, latest, conversationId } = realModelConversation(resources, task)
  if ((root?.agent?.mode ?? task.agent?.mode) !== 'real') return null
  const project = validateTurnProject(resources, task)
  const { planned, providers, routeState } = realModelRoute(resources, latest.agent?.model ?? task.agent?.model)
  const chatContext = resolveChatContext(resources, task, action, conversationId)
  const contextSummary = chatContext?.contextSummary
  const targetTurn = action.kind === 'edit_turn' ? conversation?.turns.find((turn) => turn.id === action.turn_id) : undefined
  const previousText = targetTurn?.text
  const request = buildTurnRequest(action, { project, conversationId, latest, providers, planned, previousText, contextSummary })
  return { request, binding: buildTurnBinding(action, { conversationId, latest, previousText, chatContext, contextSummary, targetTurn, routeState }) }
}

const validateTurnProject = (resources: RealModelCommandGuardResources, task: GuardTask): GuardProject => {
  const project = resources.projectSnapshot(task.projectId)
  if (!project) throw new LocalOperationError('Local project required')
  if (!project.permissions.modelSend) throw new LocalOperationError('Model send is not authorized')
  return project
}

const resolveChatContext = (resources: RealModelCommandGuardResources, task: GuardTask, action: TurnAction, conversationId: string) =>
  action.kind === 'submit_turn' && action.chatInputId ? realModelChatContext(resources, task.projectId, action.chatInputId, conversationId, action.text) : null

const buildTurnRequest = (
  action: TurnAction,
  values: {
    project: GuardProject
    conversationId: string
    latest: GuardTask
    providers: ReturnType<typeof realModelRoute>['providers']
    planned: ReturnType<typeof realModelRoute>['planned']
    previousText: string | undefined
    contextSummary: string[] | undefined
  },
) =>
  realModelTurnConfirmation({
    project: { id: values.project.id, name: values.project.name },
    conversationId: values.conversationId,
    taskId: values.latest.taskId,
    model: `${values.planned.route.provider}/${values.planned.route.id}`,
    baseURL: values.planned.route.baseURL,
    summary: modelSummary(values.providers, values.planned.route),
    prompt: action.text,
    ...(values.previousText !== undefined ? { previousText: values.previousText } : {}),
    ...(values.contextSummary?.length ? { contextSummary: values.contextSummary } : {}),
    edit: action.kind === 'edit_turn',
  })

const buildTurnBinding = (
  action: TurnAction,
  values: {
    conversationId: string
    latest: GuardTask
    previousText: string | undefined
    chatContext: ReturnType<typeof resolveChatContext>
    contextSummary: string[] | undefined
    targetTurn: GuardTurn | undefined
    routeState: ReturnType<typeof realModelRoute>['routeState']
  },
): string =>
  canonicalJson({
    conversationId: values.conversationId,
    taskId: values.latest.taskId,
    edit: action.kind === 'edit_turn',
    prompt: action.text,
    previousText: values.previousText ?? null,
    chatInputId: action.kind === 'submit_turn' ? (action.chatInputId ?? null) : null,
    contextSummary: values.contextSummary ?? null,
    chatDocument: values.chatContext?.document ?? null,
    turn: values.targetTurn ?? null,
    routeState: values.routeState,
  })
