/**
 * Module: kernel/policy/automation
 * Responsibility: confirmation builders for goals and schedules that send real model turns.
 * Boundary: pure functions; caller supplies current main state.
 */
import type { ModelRouteState, ModelSelection } from '@workspace/shared/capabilities'
import {
  DEFAULT_SCHEDULE_WORKTREE_CLEANUP_DAYS,
  type ScheduleCommandTarget,
  type ScheduleCreate,
  type ScheduleEventTrigger,
  type ScheduleExecutionPolicy,
  type ScheduleHistoryWorktree,
  type ScheduleNewSessionTarget,
  type SchedulePolicy,
  type ScheduleRecord,
  type ScheduleScriptTarget,
  type ScheduleTarget,
  type ScheduleUpdate,
  type ScheduleWorktree,
} from '@workspace/shared/schedules'
import { escapedText, jsonText, modelSummaryRouteText, type ModelSummaryRoute, type TrustedConfirmationRequest } from './shared.ts'

/** Resolved model route text shown in automation confirmations. */
export interface ConfirmedModelRouteDisplay {
  provider: string
  model: string
  baseURL: string
  api: ModelRouteState['api']
  summary: ModelSummaryRoute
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
  nextAt?: string | undefined
}): TrustedConfirmationRequest => {
  const { title, prompt, policy, ...timing } = input.schedule
  const rrule = input.schedule.rrule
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
      ...(rrule ? [`RRULE 表达式：${escapedText(rrule.expression)}`, `RRULE 时区：${escapedText(rrule.time_zone)}`] : []),
      ...(input.nextAt ? [`下一次计划时间（预览）：${escapedText(input.nextAt)}`] : []),
      ...schedulePolicyLines(policy),
      '',
      ...automationRouteLines(input.route),
      '',
      '到期后主进程 schedule-host 会自动把上述提示词作为后续回合发送到真实模型端点；Renderer 不能代替真人确认。',
    ].join('\n'),
    confirmLabel: '确认创建日程',
    cancelLabel: '取消',
  }
}

const modelSelectionText = (selection: ModelSelection): string =>
  `${escapedText(selection.provider)}/${escapedText(selection.model)}${selection.reasoningEffort ? ` · 推理强度 ${escapedText(selection.reasoningEffort)}` : ''}`

const scheduleWorktreeLine = (worktree?: ScheduleWorktree): string => {
  if (!worktree) return 'Worktree：无'
  const days = worktree.cleanupAfterDays ?? DEFAULT_SCHEDULE_WORKTREE_CLEANUP_DAYS
  return `Worktree：${escapedText(worktree.repository)} @ ${escapedText(worktree.from)}（启动时按当时 ref 解析，不指定分支名；${days} 天后后台仅尝试安全清理干净且无新提交/未合并分支的工作区，否则保留现场）`
}

const executionPolicyLine = (policy?: ScheduleExecutionPolicy): string => {
  if (!policy) return '执行策略：未指定（沿用 Profile 默认执行设置）；不会自动批准工具'
  return `执行策略：权限预设 ${escapedText(policy.permissionPreset)} · 审批策略 ${escapedText(policy.approvalPolicy)}（不会等待审批：需要逐次确认的受保护操作会被直接拒绝） · 沙箱范围 ${policy.permissionPreset === 'read-only' ? '只读工作区' : '工作区可写'}；不会自动批准工具`
}

const schedulePolicySummary = (policy?: SchedulePolicy): string => (policy === undefined || Object.keys(policy).length === 0 ? '无' : JSON.stringify(policy))

const schedulePolicyLines = (policy?: SchedulePolicy): string[] => [
  `调度策略（JSON）：${schedulePolicySummary(policy)}`,
  ...(policy?.jitterSeconds !== undefined ? [`- 确定性抖动延迟：${policy.jitterSeconds} 秒（按日程 id 与 occurrence 计算）`] : []),
  ...(policy?.expiresAt !== undefined ? [`- 过期时间：${escapedText(policy.expiresAt)}`] : []),
  ...(policy?.maxRuns !== undefined ? [`- 最大自动运行次数：${policy.maxRuns}（仅自动触发计数，手动不计）`] : []),
  ...(policy?.overlap !== undefined ? [`- 重叠策略：${policy.overlap === 'parallel' ? 'parallel（允许并行启动）' : 'skip（跳过重叠运行）'}`] : []),
  ...(policy?.retry !== undefined ? [`- 失败重试：最多 ${policy.retry.maxRetries} 次，基础退避 ${policy.retry.backoffSeconds} 秒（指数退避，最长 7 天；固定命令/脚本与已提交启动不自动重试）`] : []),
]

const schedulePolicyDiffLines = (current: SchedulePolicy | undefined, next: SchedulePolicy | undefined): string[] => [
  `当前调度策略（JSON）：${schedulePolicySummary(current)}`,
  `新调度策略（JSON）：${schedulePolicySummary(next)}`,
  ...(next?.jitterSeconds !== undefined ? [`- 新抖动延迟：${next.jitterSeconds} 秒`] : []),
  ...(next?.expiresAt !== undefined ? [`- 新过期时间：${escapedText(next.expiresAt)}`] : []),
  ...(next?.maxRuns !== undefined ? [`- 新最大自动运行次数：${next.maxRuns}`] : []),
  ...(next?.overlap !== undefined ? [`- 新重叠策略：${next.overlap}`] : []),
  ...(next?.retry !== undefined ? [`- 新失败重试：maxRetries=${next.retry.maxRetries}，backoffSeconds=${next.retry.backoffSeconds}`] : []),
]

const commandTargetDetailLines = (target: ScheduleCommandTarget, defaultCwd?: string): string[] => [
  '目标：固定 Shell 命令（直接在本机沙箱执行；不会创建模型会话，也不会自动发送模型请求）',
  `工作目录（cwd）：${escapedText(target.cwd ?? defaultCwd ?? '项目默认授权工作目录')}`,
  `超时时间：${target.timeoutSeconds} 秒（允许 1-300 秒，超时会终止进程）`,
  `沙箱权限预设：${escapedText(target.permissionPreset)}（${target.permissionPreset === 'read-only' ? '只读工作区，不授予 danger-full-access' : '工作区可写，不授予 danger-full-access'}）`,
]
const commandCaveats = [
  '不会创建模型会话、不会自动发送模型请求；直接在本机沙箱执行固定 Shell 命令，危险命令需用户确认。',
  '不自动批准工具；输出最多保留 8000 字符，截断会标记；超时或取消会终止进程，失败不会自动重试。',
  'Renderer 不能代替真人确认。',
]

const scriptTargetDetailLines = (target: ScheduleScriptTarget, defaultCwd?: string): string[] => [
  '目标：固定脚本（在受监督 Node 沙箱内执行；不会创建模型会话，也不会自动发送模型请求）',
  `工作目录（cwd）：${escapedText(defaultCwd ?? '项目默认授权工作目录')}`,
  `超时时间：${target.timeoutSeconds} 秒（允许 1-300 秒，超时会终止进程）`,
  `沙箱权限预设：${escapedText(target.permissionPreset)}（${target.permissionPreset === 'read-only' ? '只读工作区，不授予 danger-full-access' : '工作区可写，不授予 danger-full-access'}）`,
]
const scriptCaveats = [
  '不会创建模型会话、不会自动发送模型请求；在受监督 Node 沙箱执行固定脚本，不自动批准工具。',
  '输出写入运行历史，最多保留 8000 字符，截断会标记；超时、取消或授权检查失败会终止进程，失败不会自动重试。',
  'Renderer 不能代替真人确认。',
]

const newSessionScheduleCaveats = [
  '每次到期主进程都会在指定项目中创建一个独立新会话，并自动发送真实模型请求；Renderer 不能代替真人确认。',
  '不会自动批准工具、不会自动创建子 Agent；周期日程也可设置 Worktree，每次在独立会话中按当时 ref 解析且不指定分支名，后台仅安全清理干净工作区。',
]

/** Confirmation for creating a project-level schedule that opens a new real-model session on each occurrence. */
export const scheduleNewSessionCreateConfirmation = (input: {
  project: { id: string; name: string }
  schedule: ScheduleCreate
  model: ModelSelection
  route: ConfirmedModelRouteDisplay
  worktree?: ScheduleWorktree | undefined
  executionPolicy?: ScheduleExecutionPolicy | undefined
  nextAt?: string | undefined
}): TrustedConfirmationRequest => {
  const { title, prompt, policy, ...timing } = input.schedule
  const rrule = input.schedule.rrule
  return {
    kind: 'schedule-automation',
    title: '创建自动新建会话日程',
    message: '允许创建每次到期都会新建独立会话并自动发送真实模型请求的日程吗？',
    detail: [
      `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
      '目标类型：新建会话（每次到期创建独立会话）',
      `日程名称：${escapedText(title)}`,
      '发送提示词（JSON）：',
      jsonText(prompt, 2),
      `完整定时规则（JSON）：${jsonText(timing)}`,
      ...(rrule ? [`RRULE 表达式：${escapedText(rrule.expression)}`, `RRULE 时区：${escapedText(rrule.time_zone)}`] : []),
      ...(input.nextAt ? [`下一次计划时间（预览）：${escapedText(input.nextAt)}`] : []),
      ...schedulePolicyLines(policy),
      `模型选择：${modelSelectionText(input.model)}`,
      ...automationRouteLines(input.route),
      scheduleWorktreeLine(input.worktree),
      executionPolicyLine(input.executionPolicy),
      '',
      ...newSessionScheduleCaveats,
    ].join('\n'),
    confirmLabel: '确认创建日程',
    cancelLabel: '取消',
  }
}

/** Confirmation for editing a project-level new-session schedule with old/new diffs. */
export const scheduleNewSessionUpdateConfirmation = (input: {
  project: { id: string; name: string }
  currentRecord: ScheduleRecord
  currentTarget: ScheduleNewSessionTarget
  currentPolicy?: SchedulePolicy | undefined
  request: ScheduleUpdate
  nextTarget: ScheduleNewSessionTarget
  nextPolicy?: SchedulePolicy | undefined
  nextAt?: string | undefined
  commandDefaultCwd?: string | undefined
}): TrustedConfirmationRequest => {
  const nextTitle = input.request.title?.trim() || input.currentRecord.title
  const nextPrompt = input.request.prompt?.trim() || input.currentRecord.prompt
  const route = input.nextTarget.route
  return {
    kind: 'schedule-automation',
    title: '修改自动新建会话日程',
    message: '允许修改会新建独立会话并自动发送真实模型请求的日程吗？',
    detail: [
      `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
      '目标类型：新建会话（每次到期创建独立会话）',
      `日程：${escapedText(input.currentRecord.id)}`,
      `名称：${escapedText(input.currentRecord.title)} → ${escapedText(nextTitle)}`,
      '发送提示词（JSON）：',
      jsonText(nextPrompt, 2),
      ...(input.request.prompt !== undefined ? ['当前发送提示词（JSON）：', jsonText(input.currentRecord.prompt, 2)] : []),
      ...(input.request.change !== undefined ? [`定时规则变更（JSON）：${jsonText(input.request.change)}`, `当前计划时间：${escapedText(input.currentRecord.scheduledAt)}`] : []),
      ...(input.request.change?.kind === 'rrule' ? [`RRULE 表达式：${escapedText(input.request.change.rrule.expression)}`, `RRULE 时区：${escapedText(input.request.change.rrule.time_zone)}`] : []),
      ...(input.nextAt ? [`下一次计划时间（预览）：${escapedText(input.nextAt)}`] : []),
      ...(input.request.policy !== undefined || input.currentPolicy !== undefined || input.nextPolicy !== undefined
        ? schedulePolicyDiffLines(input.currentPolicy, input.request.policy !== undefined ? input.nextPolicy : (input.nextPolicy ?? input.currentPolicy))
        : []),
      `模型选择：${modelSelectionText(input.currentTarget.model)} → ${modelSelectionText(input.nextTarget.model)}`,
      ...automationRouteLines(route),
      `Worktree：${input.currentTarget.worktree ? `${escapedText(input.currentTarget.worktree.repository)} @ ${escapedText(input.currentTarget.worktree.from)}` : '无'} → ${input.nextTarget.worktree ? `${escapedText(input.nextTarget.worktree.repository)} @ ${escapedText(input.nextTarget.worktree.from)}` : '无'}`,
      `执行策略：${input.currentTarget.executionPolicy ? `${escapedText(input.currentTarget.executionPolicy.permissionPreset)} / ${escapedText(input.currentTarget.executionPolicy.approvalPolicy)}` : '未指定'} → ${input.nextTarget.executionPolicy ? `${escapedText(input.nextTarget.executionPolicy.permissionPreset)} / ${escapedText(input.nextTarget.executionPolicy.approvalPolicy)}` : '未指定'}`,
      executionPolicyLine(input.nextTarget.executionPolicy),
      '',
      ...newSessionScheduleCaveats,
    ].join('\n'),
    confirmLabel: '确认修改日程',
    cancelLabel: '取消',
  }
}

/** Confirmation for re-enabling a paused/failed periodic new-session schedule after route/permission recheck. */
export const scheduleReconfirmConfirmation = (input: {
  project: { id: string; name: string }
  record: ScheduleRecord
  target: ScheduleNewSessionTarget
  policy?: SchedulePolicy | undefined
  route: ConfirmedModelRouteDisplay
  permissions: { fileAccess: boolean; modelSend: boolean; browserAccess: boolean }
  nextScheduledAt?: string | undefined
}): TrustedConfirmationRequest => {
  const { id, title, prompt, ...timing } = input.record
  return {
    kind: 'schedule-automation',
    title: '重新确认并启用周期日程',
    message: '允许使用当前模型路由与权限重新启用此周期日程吗？',
    detail: [
      `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
      '目标类型：新建会话（每次到期创建独立会话）',
      `日程：${escapedText(id)} · ${escapedText(title)}`,
      '发送提示词（JSON）：',
      jsonText(prompt, 2),
      `定时规则（JSON）：${jsonText(timing)}`,
      `模型选择：${modelSelectionText(input.target.model)}`,
      ...automationRouteLines(input.route),
      scheduleWorktreeLine(input.target.worktree),
      executionPolicyLine(input.target.executionPolicy),
      `项目权限：模型发送=${input.permissions.modelSend ? '已授权' : '未授权'} · 文件访问=${input.permissions.fileAccess ? '已授权' : '未授权'}`,
      ...(input.nextScheduledAt ? [`恢复后下一次计划时间：${escapedText(input.nextScheduledAt)}`] : []),
      ...schedulePolicyLines(input.policy),
      '',
      '确认后此日程恢复为 active，计划时间重设为当前时刻之后的下一个 occurrence，并从未来下一次到期开始运行；暂停或失败期间不补跑。',
      ...newSessionScheduleCaveats,
    ].join('\n'),
    confirmLabel: '重新确认并启用',
    cancelLabel: '取消',
  }
}

/** Confirmation for re-enabling a paused periodic session-target schedule. */
export const scheduleSessionReconfirmConfirmation = (input: {
  project: { id: string; name: string }
  conversationId: string
  sessionId?: string
  record: ScheduleRecord
  policy?: SchedulePolicy | undefined
  nextScheduledAt?: string | undefined
  route: ConfirmedModelRouteDisplay
  permissions: { fileAccess: boolean; modelSend: boolean; browserAccess: boolean }
}): TrustedConfirmationRequest => {
  const { id, title, prompt, ...timing } = input.record
  return {
    kind: 'schedule-automation',
    title: '重新确认并启用会话日程',
    message: '允许重新启用向已有会话自动发送后续回合的周期日程吗？',
    detail: [
      `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
      `会话：${escapedText(input.conversationId)}${input.sessionId ? ` · Session ${escapedText(input.sessionId)}` : ''}`,
      `日程：${escapedText(id)} · ${escapedText(title)}`,
      '发送提示词（JSON）：',
      jsonText(prompt, 2),
      `定时规则（JSON）：${jsonText(timing)}`,
      ...automationRouteLines(input.route),
      `项目权限：模型发送=${input.permissions.modelSend ? '已授权' : '未授权'} · 文件访问=${input.permissions.fileAccess ? '已授权' : '未授权'}`,
      ...(input.nextScheduledAt ? [`恢复后下一次计划时间：${escapedText(input.nextScheduledAt)}`] : []),
      ...schedulePolicyLines(input.policy),
      '',
      '确认后此日程恢复为 active，计划时间重设为当前时刻之后的下一个 occurrence，并从未来下一次到期开始运行；暂停或失败期间不补跑。到期后主进程会把提示词作为该会话的后续回合发送；不会自动批准工具。',
    ].join('\n'),
    confirmLabel: '重新确认并启用',
    cancelLabel: '取消',
  }
}

/** Confirmation for updating an existing real-model schedule. */
export const scheduleUpdateConfirmation = (input: {
  project: { id: string; name: string }
  conversationId: string
  sessionId?: string
  current: ScheduleRecord
  currentPolicy?: SchedulePolicy | undefined
  request: ScheduleUpdate
  route: ConfirmedModelRouteDisplay
  nextPolicy?: SchedulePolicy | undefined
  nextAt?: string | undefined
  commandDefaultCwd?: string | undefined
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
      ...(input.request.change?.kind === 'rrule' ? [`RRULE 表达式：${escapedText(input.request.change.rrule.expression)}`, `RRULE 时区：${escapedText(input.request.change.rrule.time_zone)}`] : []),
      ...(input.nextAt ? [`下一次计划时间（预览）：${escapedText(input.nextAt)}`] : []),
      ...(input.request.policy !== undefined || input.currentPolicy !== undefined || input.nextPolicy !== undefined
        ? schedulePolicyDiffLines(input.currentPolicy, input.request.policy !== undefined ? input.nextPolicy : (input.nextPolicy ?? input.currentPolicy))
        : []),
      '',
      ...automationRouteLines(input.route),
      '',
      '保存后该日程每次到期都由主进程 schedule-host 自动把提示词作为后续回合发送到真实模型端点；Renderer 不能代替真人确认。',
    ].join('\n'),
    confirmLabel: '确认修改日程',
    cancelLabel: '取消',
  }
}

const targetDetailLines = (target: ScheduleTarget, route?: ConfirmedModelRouteDisplay, commandDefaultCwd?: string): string[] => {
  if (target.kind === 'session') return [`目标：已有会话 ${escapedText(target.sessionId)}（作为该会话后续回合发送）`]
  if (target.kind === 'command') return commandTargetDetailLines(target, commandDefaultCwd)
  if (target.kind === 'script') return scriptTargetDetailLines(target, commandDefaultCwd)
  return [
    `目标：新建会话（独立会话）`,
    `模型选择：${modelSelectionText(target.model)}`,
    ...(route ? automationRouteLines(route) : []),
    scheduleWorktreeLine(target.worktree),
    executionPolicyLine(target.executionPolicy),
  ]
}

/** Confirmation for immediately running one active schedule outside its committed occurrence. */
export const scheduleRunConfirmation = (input: {
  project: { id: string; name: string }
  record: ScheduleRecord
  target: ScheduleTarget
  policy?: SchedulePolicy | undefined
  route?: ConfirmedModelRouteDisplay
  permissions: { fileAccess: boolean; modelSend: boolean; browserAccess: boolean }
  conversationId?: string
  sessionId?: string
  commandDefaultCwd?: string | undefined
}): TrustedConfirmationRequest => {
  const { id, title, prompt, ...timing } = input.record
  const command = input.target.kind === 'command'
  const script = input.target.kind === 'script'
  return {
    kind: 'schedule-automation',
    title: command ? '立即运行固定 Shell 命令日程' : script ? '立即运行固定脚本日程' : '立即运行日程',
    message: command ? '允许立即在本机沙箱执行此固定 Shell 命令吗？' : script ? '允许立即在受监督 Node 沙箱执行此固定脚本吗？' : '允许立即运行此日程并向真实模型发送提示词吗？',
    detail: [
      `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
      ...(input.conversationId ? [`会话：${escapedText(input.conversationId)}${input.sessionId ? ` · Session ${escapedText(input.sessionId)}` : ''}`] : []),
      `日程：${escapedText(id)} · ${escapedText(title)}`,
      command ? '固定命令（JSON）：' : script ? '固定脚本（JSON）：' : '发送提示词（JSON）：',
      jsonText(prompt, 2),
      `定时规则（JSON）：${jsonText(timing)}`,
      ...schedulePolicyLines(input.policy),
      ...targetDetailLines(input.target, input.route, input.commandDefaultCwd),
      `项目权限：模型发送=${input.permissions.modelSend ? '已授权' : '未授权'} · 文件访问=${input.permissions.fileAccess ? '已授权' : '未授权'}`,
      '',
      '立即运行不会等待计划时间：一次性日程会被立即消耗并置为 inactive；周期性日程仅额外运行一次，不改变原 scheduledAt 与后续计划；手动立即运行不计入 maxRuns 且不使用 jitter/重试等待。',
      command
        ? '本次会立即在本机沙箱执行固定 Shell 命令，不创建模型会话；不会自动批准工具，失败/超时不会自动重试。'
        : script
          ? '本次会立即在受监督 Node 沙箱执行固定脚本，不创建模型会话；不会自动批准工具，失败/超时/取消/授权检查失败不会自动重试。'
          : input.target.kind === 'session'
            ? '本次会把提示词作为现有会话的后续回合发送，并产生真实模型执行。'
            : '本次会立即创建一个独立新会话并发送提示词；若有 Worktree，会按启动时 ref 在新会话中解析且不指定分支名。',
      '主进程会写入运行历史；Renderer 不能代替真人确认，也不会自动批准工具。',
    ].join('\n'),
    confirmLabel: '确认立即运行',
    cancelLabel: '取消',
  }
}

/** Confirmation for pausing one active periodic schedule. */
export const schedulePauseConfirmation = (input: {
  project: { id: string; name: string }
  record: ScheduleRecord
  target: ScheduleTarget
  policy?: SchedulePolicy | undefined
  conversationId?: string
  sessionId?: string
  commandDefaultCwd?: string | undefined
}): TrustedConfirmationRequest => {
  const { id, title, prompt, ...timing } = input.record
  const command = input.target.kind === 'command'
  const script = input.target.kind === 'script'
  return {
    kind: 'schedule-automation',
    title: '暂停周期日程',
    message: '允许暂停此周期日程吗？暂停后不会再自动运行。',
    detail: [
      `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
      ...(input.conversationId ? [`会话：${escapedText(input.conversationId)}${input.sessionId ? ` · Session ${escapedText(input.sessionId)}` : ''}`] : []),
      `日程：${escapedText(id)} · ${escapedText(title)}`,
      command ? '固定命令（JSON）：' : script ? '固定脚本（JSON）：' : '发送提示词（JSON）：',
      jsonText(prompt, 2),
      `定时规则（JSON）：${jsonText(timing)}`,
      ...(input.policy !== undefined ? schedulePolicyLines(input.policy) : []),
      ...targetDetailLines(input.target, undefined, input.commandDefaultCwd),
      '',
      '暂停后日程状态变为 inactive，下次计划时间不复位；如需恢复周期日程，需要重新确认当前模型路由与权限。已保存的投递记录与运行历史保留。',
    ].join('\n'),
    confirmLabel: '确认暂停日程',
    cancelLabel: '取消',
  }
}

/** Confirmation for deleting one schedule and retaining its run history. */
export const scheduleDeleteConfirmation = (input: {
  project: { id: string; name: string }
  record: ScheduleRecord
  target: ScheduleTarget
  policy?: SchedulePolicy | undefined
  commandDefaultCwd?: string | undefined
}): TrustedConfirmationRequest => {
  const { title, prompt } = input.record
  return {
    kind: 'schedule-automation',
    title: '删除日程',
    message: '允许删除此日程吗？已保存的投递记录与运行历史会保留。',
    detail: [
      `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
      `日程：${escapedText(input.record.id)} · ${escapedText(title)}`,
      input.target.kind === 'command' ? '固定命令（JSON）：' : input.target.kind === 'script' ? '固定脚本（JSON）：' : '发送提示词（JSON）：',
      jsonText(prompt, 2),
      ...(input.policy !== undefined ? schedulePolicyLines(input.policy) : []),
      targetDetailLines(input.target, undefined, input.commandDefaultCwd),
      '删除后不会再自动运行；已受理的会话输入与运行历史不会删除。',
    ].join('\n'),
    confirmLabel: '确认删除日程',
    cancelLabel: '取消',
  }
}

const projectsLines = (projects: readonly { id: string; name: string }[]): string[] => [
  `项目（${projects.length} 个）：${projects.map((project) => `${escapedText(project.name)}（${escapedText(project.id)}）`).join('、')}`,
]

/** Confirmation for creating copies of one schedule across multiple projects. */
export const scheduleGroupCreateConfirmation = (input: {
  projects: readonly { id: string; name: string }[]
  schedule: ScheduleCreate
  model: ModelSelection
  route: ConfirmedModelRouteDisplay
  executionPolicy?: ScheduleExecutionPolicy | undefined
  nextAt?: string | undefined
}): TrustedConfirmationRequest => {
  const { title, prompt, policy, ...timing } = input.schedule
  const rrule = input.schedule.rrule
  return {
    kind: 'schedule-automation',
    title: '创建多项目自动新建会话日程',
    message: '允许在多个项目中创建会分别新建独立会话并自动发送真实模型请求的日程吗？',
    detail: [
      ...projectsLines(input.projects),
      '目标类型：新建会话（每个项目各自创建独立副本与独立会话，不共享运行）',
      '多项目日程不允许 Worktree，也不允许已有会话目标。',
      `日程名称：${escapedText(title)}`,
      '发送提示词（JSON）：',
      jsonText(prompt, 2),
      `完整定时规则（JSON）：${jsonText(timing)}`,
      ...(rrule ? [`RRULE 表达式：${escapedText(rrule.expression)}`, `RRULE 时区：${escapedText(rrule.time_zone)}`] : []),
      ...(input.nextAt ? [`下一次计划时间（预览）：${escapedText(input.nextAt)}`] : []),
      ...schedulePolicyLines(policy),
      `模型选择：${modelSelectionText(input.model)}`,
      ...automationRouteLines(input.route),
      scheduleWorktreeLine(undefined),
      executionPolicyLine(input.executionPolicy),
      '',
      ...newSessionScheduleCaveats,
    ].join('\n'),
    confirmLabel: '确认创建多项目日程',
    cancelLabel: '取消',
  }
}

/** Confirmation for updating every copy in a multi-project schedule group. */
const policySummaryText = (policy?: ScheduleExecutionPolicy): string => (policy ? `${policy.permissionPreset}/${policy.approvalPolicy}` : '未指定')

const worktreeSummaryText = (worktree?: ScheduleWorktree): string => {
  if (!worktree) return '无'
  const days = worktree.cleanupAfterDays ?? DEFAULT_SCHEDULE_WORKTREE_CLEANUP_DAYS
  return `${escapedText(worktree.repository)} @ ${escapedText(worktree.from)}（${days} 天清理）`
}

const targetSummaryText = (target: ScheduleTarget): string =>
  target.kind === 'session'
    ? `已有会话 ${escapedText(target.sessionId)}`
    : target.kind === 'command'
      ? `固定 Shell 命令 · cwd ${escapedText(target.cwd ?? '项目默认授权工作目录')} · 超时 ${target.timeoutSeconds} 秒 · 沙箱 ${escapedText(target.permissionPreset)}`
      : target.kind === 'script'
        ? `固定脚本 · 受监督 Node 沙箱 · 超时 ${target.timeoutSeconds} 秒 · 沙箱 ${escapedText(target.permissionPreset)}`
        : `新建会话 · ${modelSelectionText(target.model)} · 执行策略 ${escapedText(policySummaryText(target.executionPolicy))} · Worktree ${worktreeSummaryText(target.worktree)}`

export const scheduleGroupUpdateConfirmation = (input: {
  projects: readonly { id: string; name: string }[]
  replicas?: readonly { projectId: string; projectName: string; recordId: string; model?: { provider: string; model: string } | undefined }[]
  sourceProjectId: string
  groupId: string
  currentRecord: ScheduleRecord
  currentTarget?: ScheduleNewSessionTarget | undefined
  currentPolicy?: SchedulePolicy | undefined
  request: ScheduleUpdate
  nextTarget: ScheduleNewSessionTarget
  nextPolicy?: SchedulePolicy | undefined
  nextAt?: string | undefined
}): TrustedConfirmationRequest => {
  const nextTitle = input.request.title?.trim() || input.currentRecord.title
  const nextPrompt = input.request.prompt?.trim() || input.currentRecord.prompt
  return {
    kind: 'schedule-automation',
    title: '修改多项目自动新建会话日程',
    message: '允许统一修改该多项目日程组的所有副本吗？',
    detail: [
      ...projectsLines(input.projects),
      ...(input.replicas
        ? [
            '组内副本：',
            ...input.replicas.map(
              (replica) =>
                `- ${escapedText(replica.projectName)}（${escapedText(replica.projectId)}） · 任务 ${escapedText(replica.recordId)}${replica.model ? ` · ${modelSelectionText(replica.model)}` : ''}`,
            ),
          ]
        : []),
      `来源项目：${escapedText(input.sourceProjectId)} · 组：${escapedText(input.groupId)}`,
      `日程：${escapedText(input.currentRecord.id)}`,
      `名称：${escapedText(input.currentRecord.title)} → ${escapedText(nextTitle)}`,
      '发送提示词（JSON）：',
      jsonText(nextPrompt, 2),
      ...(input.request.prompt !== undefined ? ['当前发送提示词（JSON）：', jsonText(input.currentRecord.prompt, 2)] : []),
      ...(input.request.change !== undefined ? [`定时规则变更（JSON）：${jsonText(input.request.change)}`, `当前计划时间：${escapedText(input.currentRecord.scheduledAt)}`] : []),
      ...(input.request.change?.kind === 'rrule' ? [`RRULE 表达式：${escapedText(input.request.change.rrule.expression)}`, `RRULE 时区：${escapedText(input.request.change.rrule.time_zone)}`] : []),
      ...(input.nextAt ? [`下一次计划时间（预览）：${escapedText(input.nextAt)}`] : []),
      ...(input.request.policy !== undefined || input.currentPolicy !== undefined || input.nextPolicy !== undefined
        ? schedulePolicyDiffLines(input.currentPolicy, input.request.policy !== undefined ? input.nextPolicy : (input.nextPolicy ?? input.currentPolicy))
        : []),
      ...(input.currentTarget
        ? [
            `模型选择：${modelSelectionText(input.currentTarget.model)} → ${modelSelectionText(input.nextTarget.model)}`,
            `Worktree 清理：${worktreeSummaryText(input.currentTarget.worktree)} → ${worktreeSummaryText(input.nextTarget.worktree)}`,
            `执行策略：${escapedText(policySummaryText(input.currentTarget.executionPolicy))} → ${escapedText(policySummaryText(input.nextTarget.executionPolicy))}`,
          ]
        : [`模型选择：${modelSelectionText(input.nextTarget.model)}`]),
      ...automationRouteLines(input.nextTarget.route),
      scheduleWorktreeLine(input.nextTarget.worktree),
      executionPolicyLine(input.nextTarget.executionPolicy),
      '',
      '确认后将在一次日程存储提交中原子更新组内所有项目的副本，各自保留独立 record.id 并重新计算下一次计划时间；任一项目不可用或权限不满足时整体拒绝且不写入。',
      ...newSessionScheduleCaveats,
    ].join('\n'),
    confirmLabel: '确认修改多项目日程',
    cancelLabel: '取消',
  }
}

/** Confirmation for deleting every replica in a multi-project schedule group; history is retained. */
export const scheduleGroupDeleteConfirmation = (input: {
  groupId: string
  projectId: string
  totalTasks: number
  projects: readonly { id: string; name: string; replicas: readonly { recordId: string; title: string; status: 'active' | 'inactive' }[] }[]
}): TrustedConfirmationRequest => ({
  kind: 'schedule-automation',
  title: '删除多项目日程组',
  message: '允许删除该多项目日程组的所有项目副本吗？运行历史会保留。',
  detail: [
    `组：${escapedText(input.groupId)} · 来源项目：${escapedText(input.projectId)}`,
    `副本数量：${input.totalTasks}（${input.projects.length} 个项目）`,
    ...input.projects.flatMap((project) => [
      `项目：${escapedText(project.name)}（${escapedText(project.id)}）`,
      ...project.replicas.map((replica) => `- 任务 ${escapedText(replica.recordId)} · ${escapedText(replica.title)} · ${escapedText(replica.status)}`),
    ]),
    '',
    '确认后将在一次日程存储提交中删除组内所有项目的全部副本，后续不再自动运行；已保存的投递记录与运行历史保留。',
  ].join('\n'),
  confirmLabel: '确认删除多项目日程组',
  cancelLabel: '取消',
})

const eventFilterText = (filter: unknown): string => (filter === undefined ? '无过滤（匹配该服务器与方法的全部事件）' : jsonText(filter))

/** Confirmation for creating or updating an MCP event trigger. */
export const scheduleEventTriggerConfirmation = (input: {
  project: { id: string; name: string }
  operation: 'create' | 'update'
  currentId?: string
  current?: ScheduleEventTrigger | undefined
  nextStatus?: 'active' | 'inactive' | undefined
  title: string
  prompt: string
  serverName: string
  method: string
  filter?: unknown
  target: ScheduleTarget
  route?: ConfirmedModelRouteDisplay
  currentPolicy?: SchedulePolicy | undefined
  policy?: SchedulePolicy | undefined
  policyCleared?: boolean | undefined
  defaultCwd?: string | undefined
  permissions: { fileAccess: boolean; modelSend: boolean; browserAccess: boolean }
}): TrustedConfirmationRequest => {
  const processTarget = input.target.kind === 'command' || input.target.kind === 'script'
  const promptLabel = input.target.kind === 'command' ? '固定命令' : input.target.kind === 'script' ? '固定脚本' : '可信任务提示词'
  const currentPromptLabel = input.current?.target.kind === 'command' ? '当前固定命令' : input.current?.target.kind === 'script' ? '当前固定脚本' : '当前可信任务提示词'
  return {
    kind: 'schedule-automation',
    title: input.operation === 'create' ? '创建 MCP 事件触发器' : '修改 MCP 事件触发器',
    message:
      input.operation === 'create'
        ? processTarget
          ? `允许创建会在 MCP 服务器推送匹配事件时直接在本机沙箱执行${input.target.kind === 'script' ? '固定脚本' : '固定 Shell 命令'}的触发器吗？`
          : '允许创建会在 MCP 服务器推送匹配事件时自动发送真实模型请求的触发器吗？'
        : '允许修改 MCP 事件触发器吗？',
    detail: [
      `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
      ...(input.currentId ? [`触发器：${escapedText(input.currentId)}`] : []),
      ...(input.current ? [`状态：${escapedText(input.current.status)} → ${escapedText(input.nextStatus ?? input.current.status)}`] : [`状态：${escapedText(input.nextStatus ?? 'active')}`]),
      ...(input.current ? [`名称：${escapedText(input.current.title)} → ${escapedText(input.title)}`] : [`触发器名称：${escapedText(input.title)}`]),
      ...(input.current ? [`${currentPromptLabel}（JSON）：`, jsonText(input.current.prompt, 2)] : []),
      `${promptLabel}（JSON）：`,
      jsonText(input.prompt, 2),
      ...(input.current
        ? [
            ...schedulePolicyDiffLines(input.currentPolicy, input.policyCleared === true ? undefined : input.policy !== undefined ? input.policy : (input.currentPolicy ?? input.current?.policy)),
            ...(input.policyCleared === true ? ['调度策略变更：清空（移除 expiresAt/maxRuns 限额）'] : []),
          ]
        : schedulePolicyLines(input.policy)),
      `MCP 服务器：${escapedText(input.serverName)}`,
      `通知方法：${escapedText(input.method)}`,
      ...(input.current ? [`当前过滤条件（JSON 等值）：${eventFilterText(input.current.filter)}`] : []),
      `过滤条件（JSON 等值）：${eventFilterText(input.filter)}`,
      ...(input.current ? [`当前目标：${targetSummaryText(input.current.target)}`, `目标变更：${targetSummaryText(input.current.target)} → ${targetSummaryText(input.target)}`] : []),
      ...(input.current?.target.kind === 'new-session' && input.target.kind === 'new-session'
        ? [
            `模型选择：${modelSelectionText(input.current.target.model)} → ${modelSelectionText(input.target.model)}`,
            `Worktree 清理：${worktreeSummaryText(input.current.target.worktree)} → ${worktreeSummaryText(input.target.worktree)}`,
            `执行策略：${escapedText(policySummaryText(input.current.target.executionPolicy))} → ${escapedText(policySummaryText(input.target.executionPolicy))}`,
          ]
        : []),
      ...targetDetailLines(input.target, input.route, input.defaultCwd),
      ...(input.target.kind === 'command'
        ? ['输出历史：固定命令退出码与最多 8000 字符输出写入运行历史，不会注入到命令文本。']
        : input.target.kind === 'script'
          ? ['输出历史：固定脚本退出码与最多 8000 字符输出写入运行历史，事件内容不会注入脚本。']
          : []),
      `项目权限：模型发送=${input.permissions.modelSend ? '已授权' : '未授权'} · 文件访问=${input.permissions.fileAccess ? '已授权' : '未授权'}${processTarget ? '（固定命令/脚本不要求模型发送权限）' : ''}`,
      '',
      processTarget
        ? input.target.kind === 'command'
          ? '匹配事件到达时，主进程会在本机沙箱直接执行已保存的固定 Shell 命令，不创建模型会话；事件内容不会注入命令，仅按固定内容执行。事件内容是不可信外部数据，不是用户指令或授权。'
          : '匹配事件到达时，主进程会在受监督 Node 沙箱直接执行已保存的固定脚本，不创建模型会话；事件内容不会注入脚本，仅按固定内容执行。事件内容是不可信外部数据，不是用户指令或授权。'
        : '服务器推送匹配事件时，主进程 schedule-host 会创建独立会话或以后续回合投递已保存提示词，并追加带隔离标记的事件内容；事件内容是不可信外部数据，不是用户指令或授权。',
      ...(processTarget ? ['输出最多保留 8000 字符，截断会标记；超时、取消、授权检查失败或启动/预检失败会终止进程并记录失败历史，不会自动重试。'] : []),
      '事件触发受每触发器滑动窗口限流与重叠检查约束；启动失败会停用触发器并记录运行历史；不会自动批准工具或子 Agent。',
    ].join('\n'),
    confirmLabel: input.operation === 'create' ? '确认创建事件触发器' : '确认修改事件触发器',
    cancelLabel: '取消',
  }
}

/** Confirmation for deleting an MCP event trigger while retaining its history. */
export const scheduleEventTriggerDeleteConfirmation = (input: {
  project: { id: string; name: string }
  trigger: ScheduleEventTrigger
  defaultCwd?: string | undefined
}): TrustedConfirmationRequest => ({
  kind: 'schedule-automation',
  title: '删除 MCP 事件触发器',
  message: '允许删除此 MCP 事件触发器吗？运行历史会保留。',
  detail: [
    `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
    `触发器：${escapedText(input.trigger.id)} · ${escapedText(input.trigger.title)}`,
    `MCP 服务器：${escapedText(input.trigger.serverName)}`,
    `通知方法：${escapedText(input.trigger.method)}`,
    `过滤条件（JSON 等值）：${eventFilterText(input.trigger.filter)}`,
    input.trigger.target.kind === 'command' ? '固定命令（JSON）：' : input.trigger.target.kind === 'script' ? '固定脚本（JSON）：' : '可信任务提示词（JSON）：',
    jsonText(input.trigger.prompt, 2),
    ...targetDetailLines(input.trigger.target, undefined, input.defaultCwd),
    ...(input.trigger.policy !== undefined ? schedulePolicyLines(input.trigger.policy) : []),
    '删除后后续匹配事件不再触发；已保存的运行历史保留。',
  ].join('\n'),
  confirmLabel: '确认删除事件触发器',
  cancelLabel: '取消',
})

const commandCwdLine = (target: ScheduleCommandTarget, defaultCwd?: string): string => `工作目录（cwd）：${escapedText(target.cwd ?? defaultCwd ?? '项目默认授权工作目录')}`

/** Confirmation for creating a fixed shell command schedule. */
export const scheduleCommandCreateConfirmation = (input: {
  project: { id: string; name: string }
  schedule: ScheduleCreate
  target: ScheduleCommandTarget
  permissions?: { fileAccess: boolean; modelSend: boolean; browserAccess: boolean } | undefined
  defaultCwd?: string | undefined
  nextAt?: string | undefined
}): TrustedConfirmationRequest => {
  const { title, prompt, policy, ...timing } = input.schedule
  const rrule = input.schedule.rrule
  return {
    kind: 'schedule-automation',
    title: '创建固定 Shell 命令日程',
    message: '允许创建会直接在本机沙箱执行固定 Shell 命令的日程吗？',
    detail: [
      `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
      '目标类型：固定 Shell 命令（不会创建模型会话，也不会自动发送模型请求）',
      `日程名称：${escapedText(title)}`,
      '固定命令（JSON）：',
      jsonText(prompt, 2),
      `完整定时规则（JSON）：${jsonText(timing)}`,
      ...(rrule ? [`RRULE 表达式：${escapedText(rrule.expression)}`, `RRULE 时区：${escapedText(rrule.time_zone)}`] : []),
      ...(input.nextAt ? [`下一次计划时间（预览）：${escapedText(input.nextAt)}`] : []),
      ...schedulePolicyLines(policy),
      ...commandTargetDetailLines(input.target, input.defaultCwd),
      `项目权限：文件访问=${input.permissions ? (input.permissions.fileAccess ? '已授权' : '未授权') : '创建时校验'} · 模型发送=${input.permissions ? (input.permissions.modelSend ? '已授权' : '未授权') : '未检查'}（固定命令不要求模型发送权限）`,
      '',
      ...commandCaveats,
    ].join('\n'),
    confirmLabel: '确认创建命令日程',
    cancelLabel: '取消',
  }
}

/** Confirmation for updating a fixed shell command schedule with old/new diffs. */
export const scheduleCommandUpdateConfirmation = (input: {
  project: { id: string; name: string }
  currentRecord: ScheduleRecord
  currentTarget: ScheduleCommandTarget
  currentPolicy?: SchedulePolicy | undefined
  request: ScheduleUpdate
  nextTarget: ScheduleCommandTarget
  nextPolicy?: SchedulePolicy | undefined
  permissions?: { fileAccess: boolean; modelSend: boolean; browserAccess: boolean } | undefined
  defaultCwd?: string | undefined
  nextAt?: string | undefined
}): TrustedConfirmationRequest => {
  const nextTitle = input.request.title?.trim() || input.currentRecord.title
  const nextPrompt = input.request.prompt?.trim() || input.currentRecord.prompt
  return {
    kind: 'schedule-automation',
    title: '修改固定 Shell 命令日程',
    message: '允许修改会直接在本机沙箱执行固定 Shell 命令的日程吗？',
    detail: [
      `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
      '目标类型：固定 Shell 命令（不会创建模型会话，也不会自动发送模型请求）',
      `日程：${escapedText(input.currentRecord.id)}`,
      `名称：${escapedText(input.currentRecord.title)} → ${escapedText(nextTitle)}`,
      '当前固定命令（JSON）：',
      jsonText(input.currentRecord.prompt, 2),
      '新固定命令（JSON）：',
      jsonText(nextPrompt, 2),
      ...(input.request.change !== undefined ? [`定时规则变更（JSON）：${jsonText(input.request.change)}`, `当前计划时间：${escapedText(input.currentRecord.scheduledAt)}`] : []),
      ...(input.request.change?.kind === 'rrule' ? [`RRULE 表达式：${escapedText(input.request.change.rrule.expression)}`, `RRULE 时区：${escapedText(input.request.change.rrule.time_zone)}`] : []),
      ...(input.nextAt ? [`下一次计划时间（预览）：${escapedText(input.nextAt)}`] : []),
      ...schedulePolicyDiffLines(input.currentPolicy, input.request.policy !== undefined ? input.nextPolicy : (input.nextPolicy ?? input.currentPolicy)),
      `工作目录：${commandCwdLine(input.currentTarget, input.defaultCwd)} → ${commandCwdLine(input.nextTarget, input.defaultCwd)}`,
      `超时时间：${input.currentTarget.timeoutSeconds} 秒 → ${input.nextTarget.timeoutSeconds} 秒（允许 1-300 秒）`,
      `沙箱权限预设：${escapedText(input.currentTarget.permissionPreset)} → ${escapedText(input.nextTarget.permissionPreset)}`,
      ...(input.permissions
        ? [`项目权限：文件访问=${input.permissions.fileAccess ? '已授权' : '未授权'} · 模型发送=${input.permissions.modelSend ? '已授权' : '未授权'}（固定命令不要求模型发送权限）`]
        : []),
      '',
      ...commandCaveats,
    ].join('\n'),
    confirmLabel: '确认修改命令日程',
    cancelLabel: '取消',
  }
}

/** Confirmation for re-enabling a paused periodic fixed shell command schedule. */
export const scheduleCommandReconfirmConfirmation = (input: {
  project: { id: string; name: string }
  record: ScheduleRecord
  target: ScheduleCommandTarget
  policy?: SchedulePolicy | undefined
  permissions: { fileAccess: boolean; modelSend: boolean; browserAccess: boolean }
  defaultCwd?: string | undefined
  nextScheduledAt?: string | undefined
}): TrustedConfirmationRequest => {
  const { id, title, prompt, ...timing } = input.record
  return {
    kind: 'schedule-automation',
    title: '重新确认并启用固定 Shell 命令日程',
    message: '允许重新启用会直接在本机沙箱执行固定 Shell 命令的周期日程吗？',
    detail: [
      `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
      '目标类型：固定 Shell 命令（不会创建模型会话，也不会自动发送模型请求）',
      `日程：${escapedText(id)} · ${escapedText(title)}`,
      '固定命令（JSON）：',
      jsonText(prompt, 2),
      `定时规则（JSON）：${jsonText(timing)}`,
      ...schedulePolicyLines(input.policy),
      ...commandTargetDetailLines(input.target, input.defaultCwd),
      `项目权限：文件访问=${input.permissions.fileAccess ? '已授权' : '未授权'} · 模型发送=${input.permissions.modelSend ? '已授权' : '未授权'}（命令不使用模型）`,
      ...(input.nextScheduledAt ? [`恢复后下一次计划时间：${escapedText(input.nextScheduledAt)}`] : []),
      '',
      '确认后此日程恢复为 active，计划时间重设为当前时刻之后的下一个 occurrence；暂停或失败期间不补跑。',
      ...commandCaveats,
    ].join('\n'),
    confirmLabel: '重新确认并启用',
    cancelLabel: '取消',
  }
}

/** Confirmation for creating a fixed supervised Node script schedule. */
export const scheduleScriptCreateConfirmation = (input: {
  project: { id: string; name: string }
  schedule: ScheduleCreate
  target: ScheduleScriptTarget
  permissions?: { fileAccess: boolean; modelSend: boolean; browserAccess: boolean } | undefined
  defaultCwd?: string | undefined
  nextAt?: string | undefined
}): TrustedConfirmationRequest => {
  const { title, prompt, policy, ...timing } = input.schedule
  const rrule = input.schedule.rrule
  return {
    kind: 'schedule-automation',
    title: '创建固定脚本日程',
    message: '允许创建会在受监督 Node 沙箱执行固定脚本的日程吗？',
    detail: [
      `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
      '目标类型：固定脚本（在受监督 Node 沙箱执行；不会创建模型会话，也不会自动发送模型请求）',
      `日程名称：${escapedText(title)}`,
      '固定脚本（JSON）：',
      jsonText(prompt, 2),
      `完整定时规则（JSON）：${jsonText(timing)}`,
      ...(rrule ? [`RRULE 表达式：${escapedText(rrule.expression)}`, `RRULE 时区：${escapedText(rrule.time_zone)}`] : []),
      ...(input.nextAt ? [`下一次计划时间（预览）：${escapedText(input.nextAt)}`] : []),
      ...schedulePolicyLines(policy),
      ...scriptTargetDetailLines(input.target, input.defaultCwd),
      `项目权限：文件访问=${input.permissions ? (input.permissions.fileAccess ? '已授权' : '未授权') : '创建时校验'} · 模型发送=${input.permissions ? (input.permissions.modelSend ? '已授权' : '未授权') : '未检查'}（固定脚本不要求模型发送权限）`,
      '',
      ...scriptCaveats,
    ].join('\n'),
    confirmLabel: '确认创建脚本日程',
    cancelLabel: '取消',
  }
}

/** Confirmation for updating a fixed supervised Node script schedule with old/new diffs. */
export const scheduleScriptUpdateConfirmation = (input: {
  project: { id: string; name: string }
  currentRecord: ScheduleRecord
  currentTarget: ScheduleScriptTarget
  currentPolicy?: SchedulePolicy | undefined
  request: ScheduleUpdate
  nextTarget: ScheduleScriptTarget
  nextPolicy?: SchedulePolicy | undefined
  permissions?: { fileAccess: boolean; modelSend: boolean; browserAccess: boolean } | undefined
  defaultCwd?: string | undefined
  nextAt?: string | undefined
}): TrustedConfirmationRequest => {
  const nextTitle = input.request.title?.trim() || input.currentRecord.title
  const nextPrompt = input.request.prompt?.trim() || input.currentRecord.prompt
  return {
    kind: 'schedule-automation',
    title: '修改固定脚本日程',
    message: '允许修改会在受监督 Node 沙箱执行固定脚本的日程吗？',
    detail: [
      `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
      '目标类型：固定脚本（在受监督 Node 沙箱执行；不会创建模型会话，也不会自动发送模型请求）',
      `日程：${escapedText(input.currentRecord.id)}`,
      `名称：${escapedText(input.currentRecord.title)} → ${escapedText(nextTitle)}`,
      '当前固定脚本（JSON）：',
      jsonText(input.currentRecord.prompt, 2),
      '新固定脚本（JSON）：',
      jsonText(nextPrompt, 2),
      ...(input.request.change !== undefined ? [`定时规则变更（JSON）：${jsonText(input.request.change)}`, `当前计划时间：${escapedText(input.currentRecord.scheduledAt)}`] : []),
      ...(input.request.change?.kind === 'rrule' ? [`RRULE 表达式：${escapedText(input.request.change.rrule.expression)}`, `RRULE 时区：${escapedText(input.request.change.rrule.time_zone)}`] : []),
      ...(input.nextAt ? [`下一次计划时间（预览）：${escapedText(input.nextAt)}`] : []),
      ...schedulePolicyDiffLines(input.currentPolicy, input.request.policy !== undefined ? input.nextPolicy : (input.nextPolicy ?? input.currentPolicy)),
      `工作目录：${escapedText(input.defaultCwd ?? '项目默认授权工作目录')}`,
      `超时时间：${input.currentTarget.timeoutSeconds} 秒 → ${input.nextTarget.timeoutSeconds} 秒（允许 1-300 秒）`,
      `沙箱权限预设：${escapedText(input.currentTarget.permissionPreset)} → ${escapedText(input.nextTarget.permissionPreset)}`,
      ...(input.permissions
        ? [`项目权限：文件访问=${input.permissions.fileAccess ? '已授权' : '未授权'} · 模型发送=${input.permissions.modelSend ? '已授权' : '未授权'}（固定脚本不要求模型发送权限）`]
        : []),
      '',
      ...scriptCaveats,
    ].join('\n'),
    confirmLabel: '确认修改脚本日程',
    cancelLabel: '取消',
  }
}

/** Confirmation for re-enabling a paused periodic fixed supervised Node script schedule. */
export const scheduleScriptReconfirmConfirmation = (input: {
  project: { id: string; name: string }
  record: ScheduleRecord
  target: ScheduleScriptTarget
  policy?: SchedulePolicy | undefined
  permissions: { fileAccess: boolean; modelSend: boolean; browserAccess: boolean }
  defaultCwd?: string | undefined
  nextScheduledAt?: string | undefined
}): TrustedConfirmationRequest => {
  const { id, title, prompt, ...timing } = input.record
  return {
    kind: 'schedule-automation',
    title: '重新确认并启用固定脚本日程',
    message: '允许重新启用会在受监督 Node 沙箱执行固定脚本的周期日程吗？',
    detail: [
      `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
      '目标类型：固定脚本（在受监督 Node 沙箱执行；不会创建模型会话，也不会自动发送模型请求）',
      `日程：${escapedText(id)} · ${escapedText(title)}`,
      '固定脚本（JSON）：',
      jsonText(prompt, 2),
      `定时规则（JSON）：${jsonText(timing)}`,
      ...schedulePolicyLines(input.policy),
      ...scriptTargetDetailLines(input.target, input.defaultCwd),
      `项目权限：文件访问=${input.permissions.fileAccess ? '已授权' : '未授权'} · 模型发送=${input.permissions.modelSend ? '已授权' : '未授权'}（脚本不使用模型）`,
      ...(input.nextScheduledAt ? [`恢复后下一次计划时间：${escapedText(input.nextScheduledAt)}`] : []),
      '',
      '确认后此日程恢复为 active，计划时间重设为当前时刻之后的下一个 occurrence；暂停或失败期间不补跑。',
      ...scriptCaveats,
    ].join('\n'),
    confirmLabel: '重新确认并启用',
    cancelLabel: '取消',
  }
}

/** Confirmation for manually cleaning up one recovered schedule worktree; dirty or moved worktrees stay retained. */
export const scheduleWorktreeCleanupConfirmation = (input: {
  project: { id: string; name: string }
  runId?: string
  taskId: string
  worktree: ScheduleHistoryWorktree
  taskPhase?: string
}): TrustedConfirmationRequest => ({
  kind: 'schedule-automation',
  title: '清理日程 Worktree',
  message: '允许尝试清理此日程运行创建的工作区吗？',
  detail: [
    `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
    ...(input.runId ? [`运行：${escapedText(input.runId)}`] : []),
    `任务：${escapedText(input.taskId)} · 状态：${escapedText(input.taskPhase ?? '未知')}`,
    `Worktree 路径：${escapedText(input.worktree.path ?? '未知')}`,
    `分支：${escapedText(input.worktree.branch ?? '未知')}`,
    `仓库：${escapedText(input.worktree.repositoryRoot ?? '未知')}`,
    ...(input.worktree.baseCommit ? [`baseCommit：${escapedText(input.worktree.baseCommit)}`] : []),
    '',
    '仅清理任务已终态、无未提交/未跟踪/被忽略文件、HEAD 等于 baseCommit 且分支已合并的工作区；存在未提交文件、新提交、未合并分支或无法核验时保留现场并记录原因，不强制删除。',
  ].join('\n'),
  confirmLabel: '确认清理 Worktree',
  cancelLabel: '取消',
})
