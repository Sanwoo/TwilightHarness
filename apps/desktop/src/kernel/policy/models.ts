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
  mode?: 'fake' | 'real'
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
  message: `允许为项目「${escapedText(input.project.name)}」创建真实模型任务并发送上下文吗？`,
  detail: [
    `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
    ...realModelRouteDetailLines(input),
    ...(input.fork
      ? [
          `分支来源会话：${escapedText(input.fork.sourceTitle ?? '（未知名称）')}（${escapedText(input.fork.sourceConversationId)}）`,
          `分支来源轮次：${escapedText(input.fork.sourceTaskId)} · 版本 ${input.fork.sourceVersion} · 尝试 ${input.fork.sourceAttempt}${input.fork.boundary !== undefined ? ` · 截点 ${input.fork.boundary}` : ''}${input.fork.mode ? ` · 模式 ${input.fork.mode}` : ''}`,
          `继承分支历史上下文：${input.fork.messages} 条消息，${input.fork.bytes} 字节；将随任务提示词发送给模型。`,
        ]
      : []),
    escapedText(input.contextNotice ?? '将向模型服务发送提示词以及本项目已授权的文件、附件和历史上下文。'),
    ...(input.contextSummary?.length ? ['', '结构化输入引用与附件：', ...input.contextSummary.map((entry) => `- ${escapedText(entry)}`)] : []),
    '',
    '完整提示词（JSON）：',
    jsonText(input.prompt),
    '',
    '真实模型请求（包括上下文压缩摘要）会离开本机并发送到上述模型端点；只有在本机作为真实操作确认后才会创建任务。',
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
  message: input.edit ? `允许修改项目「${escapedText(input.project.name)}」中待发送的真实模型消息吗？` : `允许向项目「${escapedText(input.project.name)}」的真实模型会话发送新消息吗？`,
  detail: [
    `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
    `会话：${escapedText(input.conversationId)} · 任务：${escapedText(input.taskId)}`,
    ...realModelRouteDetailLines(input),
    ...(input.previousText !== undefined ? ['', '原消息（JSON）：', jsonText(input.previousText, 2)] : []),
    ...(input.contextSummary?.length ? ['', '结构化输入引用与附件：', ...input.contextSummary.map((entry) => `- ${escapedText(entry)}`)] : []),
    '',
    '完整提示词（JSON）：',
    jsonText(input.prompt, 2),
    '',
    '真实模型请求（包括上下文压缩摘要）会离开本机并发送到上述模型端点；只有在本机作为真实操作确认后才会发送。',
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
  title: '向真实模型子代理发送消息',
  message: `允许向项目「${escapedText(input.project.name)}」中的真实模型子代理发送消息吗？`,
  detail: [
    `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
    `会话：${escapedText(input.conversationId)} · 父任务：${escapedText(input.taskId)}`,
    `子代理：${escapedText(input.child.id)} · 尝试 ${input.child.attempt} · 角色 ${escapedText(input.child.role)}`,
    `子代理目标（JSON）：${jsonText(input.child.goal)}`,
    `投递：${escapedText(input.delivery)} · 请求：${escapedText(input.requestId)}`,
    ...realModelRouteDetailLines(input),
    '',
    '完整消息（JSON）：',
    jsonText(input.prompt, 2),
    '',
    '发送后子代理会把该消息及其上下文发送到上述真实模型端点，并可能在当前项目权限下继续调用工具；Renderer 不能代替真人确认。',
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
  message: `允许把本次回答发送给项目「${escapedText(input.project.name)}」中的真实模型会话吗？`,
  detail: [
    `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
    `会话：${escapedText(input.conversationId)} · 任务：${escapedText(input.taskId)}${input.latestTaskId && input.latestTaskId !== input.taskId ? ` · 最新任务：${escapedText(input.latestTaskId)}` : ''}`,
    `问答：${escapedText(input.question.id)} · 工具 ${escapedText(input.question.tool)} · 状态 ${escapedText(input.question.status)}`,
    ...realModelRouteDetailLines(input),
    '',
    '问题（JSON）：',
    jsonText(input.question.items, 2),
    '',
    '回答（JSON）：',
    jsonText(input.answer, 2),
    '',
    input.question.status === 'pending'
      ? '该超时问答的回答会作为后续消息入队并触发新的真实模型回合；回答内容会发送到上述模型端点。'
      : '提交后等待中的工具将收到此回答，真实模型会继续把后续请求发送到上述模型端点。',
    'Renderer 不能代替真人确认。',
  ].join('\n'),
  confirmLabel: '确认提交回答',
  cancelLabel: '取消',
})

/** Automatic wake action that may trigger a real-model turn. */
export type RealModelWakeOperation = 'continue' | 'retry_child' | 'resume_queue' | 'steer_turn'
const realModelWakeCopy: Record<RealModelWakeOperation, { title: string; message: (projectName: string) => string; note: string; confirmLabel: string }> = {
  continue: {
    title: '继续真实模型任务',
    message: (projectName) => `允许继续执行项目「${projectName}」中的真实模型任务吗？`,
    note: '继续后当前任务会恢复执行，已有输入和上下文将发送到上述真实模型端点。',
    confirmLabel: '确认继续任务',
  },
  retry_child: {
    title: '重试真实模型子代理',
    message: (projectName) => `允许重试项目「${projectName}」中的真实模型子代理吗？`,
    note: '重试会启动新的子代理尝试，其目标与上下文将发送到上述真实模型端点。',
    confirmLabel: '确认重试子代理',
  },
  resume_queue: {
    title: '恢复真实模型消息队列',
    message: (projectName) => `允许恢复项目「${projectName}」中的真实模型消息队列吗？`,
    note: '恢复队列会立即发送下列等待中的真实模型输入并触发新回合。',
    confirmLabel: '确认恢复队列',
  },
  steer_turn: {
    title: '立即投递真实模型排队消息',
    message: (projectName) => `允许将项目「${projectName}」中的排队消息立即作为下一步发送给真实模型吗？`,
    note: '立即投递会让该排队消息在下一步发送到上述真实模型端点。',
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
      `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
      `会话：${escapedText(input.conversationId)} · 任务：${escapedText(input.taskId)}`,
      ...(input.child ? [`子代理：${escapedText(input.child.id)} · 尝试 ${input.child.attempt} · 角色 ${escapedText(input.child.role)}`, `子代理目标（JSON）：${jsonText(input.child.goal)}`] : []),
      ...(input.turn ? [`排队消息：${escapedText(input.turn.id)} · 版本 ${input.turn.revision}`, '消息内容（JSON）：', jsonText(input.turn.text, 2)] : []),
      ...(input.turns?.length ? ['等待中的消息（JSON）：', jsonText(input.turns, 2)] : []),
      ...(input.pendingInputs ? [`待处理输入：${input.pendingInputs} 条`] : []),
      '',
      ...realModelRouteDetailLines(input),
      '',
      copy.note,
      'Renderer 不能代替真人确认。',
    ].join('\n'),
    confirmLabel: copy.confirmLabel,
    cancelLabel: '取消',
  }
}
