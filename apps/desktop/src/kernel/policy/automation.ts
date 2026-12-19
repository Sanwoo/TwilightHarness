/**
 * Module: kernel/policy/automation
 * Responsibility: confirmation builders for goals and schedules that send real model turns.
 * Boundary: pure functions; caller supplies current main state.
 */
import type { ScheduleCreate, ScheduleRecord, ScheduleUpdate } from '@workspace/shared/schedules'
import { escapedText, jsonText, modelSummaryRouteText, type ModelSummaryRoute, type TrustedConfirmationRequest } from './shared.ts'

/** Resolved model route text shown in automation confirmations. */
export interface ConfirmedModelRouteDisplay {
  provider: string
  model: string
  baseURL: string
  api: string
  summary?: ModelSummaryRoute
}

const automationRouteLines = (route: ConfirmedModelRouteDisplay): string[] => [
  `模型：${escapedText(route.provider)}/${escapedText(route.model)} · ${escapedText(route.baseURL)}（${escapedText(route.api)}）`,
  ...(route.summary ? [`摘要模型端点：${modelSummaryRouteText(route.summary)}`] : []),
]

/** Confirmation for creating, resuming or editing a real-model goal. */
export const goalAutomationConfirmation = (input: {
  project: { id: string; name: string }
  conversationId: string
  sessionId?: string
  operation: 'create' | 'resume' | 'edit'
  objective: string
  previousObjective?: string
  maxGoalRounds: number
  route: ConfirmedModelRouteDisplay
}): TrustedConfirmationRequest => ({
  kind: 'goal-automation',
  title: input.operation === 'create' ? '启动自动目标回合' : input.operation === 'resume' ? '恢复自动目标回合' : '修改已启动目标',
  message:
    input.operation === 'create'
      ? `允许在项目「${escapedText(input.project.name)}」中创建会持续自动发送真实模型回合的目标吗？`
      : input.operation === 'resume'
        ? `允许恢复项目「${escapedText(input.project.name)}」中自动发送真实模型回合的目标吗？`
        : '允许修改会自动发送真实模型回合的目标吗？',
  detail: [
    `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
    `会话：${escapedText(input.conversationId)}${input.sessionId ? ` · Session ${escapedText(input.sessionId)}` : ''}`,
    `操作：${input.operation}`,
    ...(input.previousObjective !== undefined && input.previousObjective !== input.objective ? [`原目标：${jsonText(input.previousObjective)}`] : []),
    `目标：${jsonText(input.objective)}`,
    `最大轮数：${input.maxGoalRounds}`,
    '',
    ...automationRouteLines(input.route),
    '',
    '目标处于 armed 状态时，主进程 goal-driver 会自动把包含该目标的 <goal_round> 提示词作为后续回合发送到上述真实模型端点，直到目标暂停、完成或达到轮数上限；Renderer 不能代替真人确认。',
  ].join('\n'),
  confirmLabel: input.operation === 'create' ? '确认启动目标' : input.operation === 'resume' ? '确认恢复目标' : '确认修改目标',
  cancelLabel: '取消',
})

/** Confirmation for creating a schedule that sends real-model prompts. */
export const scheduleCreateConfirmation = (input: {
  project: { id: string; name: string }
  conversationId: string
  sessionId?: string
  schedule: ScheduleCreate
  route: ConfirmedModelRouteDisplay
}): TrustedConfirmationRequest => {
  const { title, prompt, ...timing } = input.schedule
  return {
    kind: 'schedule-automation',
    title: '创建自动真实模型日程',
    message: '允许创建会向真实模型自动发送提示词的日程吗？',
    detail: [
      `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
      `会话：${escapedText(input.conversationId)}${input.sessionId ? ` · Session ${escapedText(input.sessionId)}` : ''}`,
      `日程名称：${escapedText(title)}`,
      '交付提示词（JSON）：',
      jsonText(prompt, 2),
      `定时规则（JSON）：${jsonText(timing)}`,
      '',
      ...automationRouteLines(input.route),
      '',
      '到期后主进程 schedule-host 会自动把上述提示词作为后续回合发送到真实模型端点；Renderer 不能代替真人确认。',
    ].join('\n'),
    confirmLabel: '确认创建日程',
    cancelLabel: '取消',
  }
}

/** Confirmation for updating an existing real-model schedule. */
export const scheduleUpdateConfirmation = (input: {
  project: { id: string; name: string }
  conversationId: string
  sessionId?: string
  current: ScheduleRecord
  request: ScheduleUpdate
  route: ConfirmedModelRouteDisplay
}): TrustedConfirmationRequest => {
  const nextTitle = input.request.title?.trim() || input.current.title
  const nextPrompt = input.request.prompt?.trim() || input.current.prompt
  return {
    kind: 'schedule-automation',
    title: '修改自动真实模型日程',
    message: '允许修改会向真实模型自动发送提示词的日程吗？',
    detail: [
      `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
      `会话：${escapedText(input.conversationId)}${input.sessionId ? ` · Session ${escapedText(input.sessionId)}` : ''}`,
      `日程：${escapedText(input.current.id)}`,
      `名称：${escapedText(input.current.title)} → ${escapedText(nextTitle)}`,
      '交付提示词（JSON）：',
      jsonText(nextPrompt, 2),
      ...(input.request.prompt !== undefined ? ['当前交付提示词（JSON）：', jsonText(input.current.prompt, 2)] : []),
      ...(input.request.change !== undefined ? [`定时规则变更（JSON）：${jsonText(input.request.change)}`, `当前计划时间：${escapedText(input.current.scheduledAt)}`] : []),
      '',
      ...automationRouteLines(input.route),
      '',
      '保存后该日程每次到期都由主进程 schedule-host 自动把提示词作为后续回合发送到真实模型端点；Renderer 不能代替真人确认。',
    ].join('\n'),
    confirmLabel: '确认修改日程',
    cancelLabel: '取消',
  }
}
