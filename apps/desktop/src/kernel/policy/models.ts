/**
 * Module: kernel/policy/models
 * Responsibility: real-model send confirmations, model endpoint/remove/switch policies and fork context descriptions.
 * Boundary: pure functions over provider views and current route state.
 */
import type { UserQuestionAnswer, UserQuestionItem } from '@workspace/shared/tasks'
import { realModelRouteDetailLines } from './model-routes.ts'
import { escapedText, jsonText, type ModelSummaryRoute, type TrustedConfirmationRequest } from './shared.ts'

export { modelSummary, modelRouteState, type ModelRouteState, type SummaryRouteReference } from './model-routes.ts'
export { modelProviderConfirmation, modelRemoveConfirmation, modelSwitchConfirmation, requiresModelProviderConfirmation, requiresModelSwitchConfirmation } from './model-provider-confirmations.ts'

/** Fork source metadata displayed when a real-model task inherits history. */
export interface ForkConfirmationContext {
  sourceConversationId: string
  sourceTitle?: string
  sourceTaskId: string
  sourceVersion: number
  sourceAttempt: number
  boundary?: number
  messages: number
  bytes: number
}

/** Confirmation for creating a real-model task and sending its context off-device. */
export const realModelTaskConfirmation = (input: {
  project: { id: string; name: string }
  model?: string
  baseURL?: string
  summary?: ModelSummaryRoute
  prompt: string
  contextNotice?: string
  contextSummary?: readonly string[]
  fork?: ForkConfirmationContext
}): TrustedConfirmationRequest => ({
  kind: 'real-model-task',
  title: '使用真实模型发送任务',
  message: `为项目「${escapedText(input.project.name)}」创建真实模型任务并发送上下文？`,
  detail: [
    `项目：${escapedText(input.project.name)}`,
    ...realModelRouteDetailLines(input),
    ...(input.fork ? [`分支：${escapedText(input.fork.sourceTitle ?? '未知')}（${escapedText(input.fork.sourceConversationId)}）· ${input.fork.messages} 条消息 · ${input.fork.bytes} 字节`] : []),
    escapedText(input.contextNotice ?? '将发送提示词、已授权文件、附件与历史上下文。'),
    ...(input.contextSummary?.length ? [`引用与附件：${input.contextSummary.map(escapedText).join('；')}`] : []),
    `内容：${jsonText(input.prompt)}`,
    '请求将发送到上述模型端点，离开本机。',
  ].join('\n'),
  confirmLabel: '确认发送真实模型任务',
  cancelLabel: '取消',
})

/** Confirmation for sending a real-model follow-up turn. */
export const realModelTurnConfirmation = (input: {
  project: { id: string; name: string }
  conversationId: string
  taskId: string
  model?: string
  baseURL?: string
  summary?: ModelSummaryRoute
  prompt: string
  previousText?: string
  contextSummary?: readonly string[]
  edit?: boolean
}): TrustedConfirmationRequest => ({
  kind: 'real-model-turn',
  title: input.edit ? '修改真实模型排队消息' : '使用真实模型发送消息',
  message: input.edit ? `修改项目「${escapedText(input.project.name)}」中待发送的消息？` : `向项目「${escapedText(input.project.name)}」的真实模型会话发送消息？`,
  detail: [
    `项目：${escapedText(input.project.name)} · 会话：${escapedText(input.conversationId)} · 任务：${escapedText(input.taskId)}`,
    ...realModelRouteDetailLines(input),
    ...(input.previousText !== undefined ? [`原消息：${jsonText(input.previousText)}`] : []),
    ...(input.contextSummary?.length ? [`引用与附件：${input.contextSummary.map(escapedText).join('；')}`] : []),
    `内容：${jsonText(input.prompt)}`,
    '请求将发送到上述模型端点。',
  ].join('\n'),
  confirmLabel: input.edit ? '确认修改消息' : '确认发送消息',
  cancelLabel: '取消',
})

/** Confirmation for starting a real-model child subagent. */
export const realModelChildConfirmation = (input: {
  project: { id: string; name: string }
  conversationId: string
  taskId: string
  child: { id: string; attempt: number; role: string; goal: string }
  requestId: string
  delivery: 'queue' | 'steer'
  prompt: string
  model?: string
  baseURL?: string
  summary?: ModelSummaryRoute
}): TrustedConfirmationRequest => ({
  kind: 'real-model-child',
  title: '发送真实模型子代理消息',
  message: `向项目「${escapedText(input.project.name)}」的真实模型子代理发送消息？`,
  detail: [
    `项目：${escapedText(input.project.name)} · 会话：${escapedText(input.conversationId)}`,
    `子代理：${escapedText(input.child.id)} · ${escapedText(input.child.role)} · 尝试 ${input.child.attempt}`,
    `目标：${jsonText(input.child.goal)}`,
    `投递：${escapedText(input.delivery)} · 请求：${escapedText(input.requestId)}`,
    ...realModelRouteDetailLines(input),
    `消息：${jsonText(input.prompt)}`,
    '消息与上下文将发送到上述端点；子代理可在当前项目权限内调用工具。',
  ].join('\n'),
  confirmLabel: '确认发送子代理消息',
  cancelLabel: '取消',
})

/** Confirmation for answering a pending real-model user question. */
export const realModelAnswerConfirmation = (input: {
  project: { id: string; name: string }
  conversationId: string
  taskId: string
  latestTaskId?: string
  question: { id: string; tool: string; status: string; items: readonly UserQuestionItem[] }
  answer: UserQuestionAnswer
  model?: string
  baseURL?: string
  summary?: ModelSummaryRoute
}): TrustedConfirmationRequest => ({
  kind: 'real-model-answer',
  title: '提交真实模型问答',
  message: `将本次回答发送给项目「${escapedText(input.project.name)}」的真实模型会话？`,
  detail: [
    `项目：${escapedText(input.project.name)} · 会话：${escapedText(input.conversationId)}`,
    `问答：${escapedText(input.question.id)} · ${escapedText(input.question.tool)} · ${escapedText(input.question.status)}`,
    ...realModelRouteDetailLines(input),
    `问题：${jsonText(input.question.items)}`,
    `回答：${jsonText(input.answer)}`,
    input.question.status === 'pending' ? '回答将作为后续消息发送到上述端点。' : '模型将收到回答并继续请求上述端点。',
  ].join('\n'),
  confirmLabel: '确认提交回答',
  cancelLabel: '取消',
})

/** Automatic wake action that may trigger a real-model turn. */
export type RealModelWakeOperation = 'continue' | 'retry_child' | 'resume_queue' | 'steer_turn'
const realModelWakeCopy: Record<RealModelWakeOperation, { title: string; message: (projectName: string) => string; note: string; confirmLabel: string }> = {
  continue: {
    title: '继续真实模型任务',
    message: (projectName) => `继续项目「${projectName}」的真实模型任务？`,
    note: '已有输入与上下文将发送到上述端点。',
    confirmLabel: '确认继续任务',
  },
  retry_child: {
    title: '重试真实模型子代理',
    message: (projectName) => `重试项目「${projectName}」的真实模型子代理？`,
    note: '子代理目标与上下文将发送到上述端点。',
    confirmLabel: '确认重试子代理',
  },
  resume_queue: {
    title: '恢复真实模型消息队列',
    message: (projectName) => `恢复项目「${projectName}」的真实模型消息队列？`,
    note: '将立即发送下列等待中的输入。',
    confirmLabel: '确认恢复队列',
  },
  steer_turn: {
    title: '立即投递真实模型排队消息',
    message: (projectName) => `立即投递项目「${projectName}」的排队消息？`,
    note: '该消息将在下一步投递到上述端点。',
    confirmLabel: '确认立即投递',
  },
}

/** Confirmation for continuing, retrying, resuming or steering a real-model task. */
export const realModelWakeConfirmation = (input: {
  project: { id: string; name: string }
  conversationId: string
  taskId: string
  operation: RealModelWakeOperation
  model?: string
  baseURL?: string
  summary?: ModelSummaryRoute
  child?: { id: string; attempt: number; role: string; goal: string }
  turn?: { id: string; revision: number; text: string }
  turns?: readonly { id: string; source: string; target: string; text: string }[]
  pendingInputs?: number
}): TrustedConfirmationRequest => {
  const copy = realModelWakeCopy[input.operation]
  return {
    kind: 'real-model-wake',
    title: copy.title,
    message: copy.message(escapedText(input.project.name)),
    detail: [
      `项目：${escapedText(input.project.name)} · 会话：${escapedText(input.conversationId)} · 任务：${escapedText(input.taskId)}`,
      ...(input.child ? [`子代理：${escapedText(input.child.id)} · ${escapedText(input.child.role)} · 目标：${jsonText(input.child.goal)}`] : []),
      ...(input.turn ? [`排队消息：${escapedText(input.turn.id)} · 内容：${jsonText(input.turn.text)}`] : []),
      ...(input.turns?.length ? [`等待中的消息：${jsonText(input.turns)}`] : []),
      ...(input.pendingInputs ? [`待处理输入：${input.pendingInputs} 条`] : []),
      ...realModelRouteDetailLines(input),
      copy.note,
    ].join('\n'),
    confirmLabel: copy.confirmLabel,
    cancelLabel: '取消',
  }
}
