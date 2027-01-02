/**
 * Module: kernel/policy/automation
 * Responsibility: confirmation builders for goals and schedules that send real model turns.
 * Boundary: pure functions; caller supplies current main state.
 */
import type { ModelRouteState, ModelSelection } from '@workspace/shared/capabilities'
import type { NetworkAllowlist } from '@workspace/shared/tasks'
import {
  DEFAULT_SCHEDULE_WORKTREE_CLEANUP_DAYS,
  type ScheduleCommandTargetWish,
  type ScheduleCreate,
  type ScheduleEventTrigger,
  type ScheduleExecutionPolicy,
  type ScheduleHistoryWorktree,
  type ScheduleNewSessionTarget,
  type ScheduleNewSessionTargetWish,
  type SchedulePolicy,
  type ScheduleRecord,
  type ScheduleScriptTargetWish,
  type ScheduleTarget,
  type ScheduleTargetWish,
  type ScheduleUpdate,
  type ScheduleWorktree,
} from '@workspace/shared/schedules'
import { escapedText, jsonText, modelSummaryRouteText, pathLabel, type ModelSummaryRoute, type ProjectPermissions, type TrustedConfirmationRequest } from './shared.ts'

/** Resolved model route text shown in automation confirmations. */
export interface ConfirmedModelRouteDisplay {
  provider: string
  model: string
  baseURL: string
  api: ModelRouteState['api']
  summary: ModelSummaryRoute
}

const automationRouteLines = (route: ConfirmedModelRouteDisplay): string[] => [
  `模型端点：${escapedText(route.provider)}/${escapedText(route.model)} · ${escapedText(route.baseURL)}（${escapedText(route.api)}）`,
  ...(route.summary ? [`摘要模型：${modelSummaryRouteText(route.summary)}`] : []),
]

const networkAllowlistText = (allowlist?: readonly string[]): string =>
  allowlist === undefined ? '未指定（默认断网）' : allowlist.length === 0 ? '无（默认断网）' : allowlist.map(escapedText).join('、')

const sameNetworkAllowlist = (left: readonly string[] | undefined, right: readonly string[] | undefined): boolean =>
  left === undefined ? right === undefined : right !== undefined && left.length === right.length && left.every((value, index): boolean => value === right[index])

const networkBoundarySuffix = '受限模式默认断网；白名单仅由主进程持有，项目内文件不能修改'

const networkAllowlistLine = (allowlist: readonly string[] | undefined, projectAllowlist?: readonly string[]): string => {
  if (allowlist !== undefined) return `网络白名单快照：${networkAllowlistText(allowlist)}（${networkBoundarySuffix}）`
  return projectAllowlist !== undefined
    ? `网络白名单快照：${networkAllowlistText(projectAllowlist)}（保存时绑定当前项目白名单；${networkBoundarySuffix}）`
    : `网络白名单：${networkAllowlistText(undefined)}（${networkBoundarySuffix}）`
}

const networkAllowlistDiffLine = (previous: readonly string[] | undefined, next: readonly string[] | undefined, projectAllowlist?: readonly string[]): string => {
  if (sameNetworkAllowlist(previous, next)) return networkAllowlistLine(next, projectAllowlist)
  return `网络白名单：${networkAllowlistText(previous)} → ${networkAllowlistText(next)}（${networkBoundarySuffix}）`
}

const scheduleTargetAllowlist = (target: { kind?: string; networkAllowlist?: readonly string[]; executionPolicy?: ScheduleExecutionPolicy | undefined }): readonly string[] | undefined =>
  target.kind === 'session' ? undefined : (target.networkAllowlist ?? target.executionPolicy?.networkAllowlist)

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
      ? `在项目「${escapedText(input.project.name)}」创建自动目标回合？`
      : input.operation === 'resume'
        ? `恢复项目「${escapedText(input.project.name)}」的自动目标回合？`
        : '修改自动目标回合？',
  detail: [
    `项目：${escapedText(input.project.name)} · 会话：${escapedText(input.conversationId)}`,
    ...(input.previousObjective !== undefined && input.previousObjective !== input.objective ? [`原目标：${jsonText(input.previousObjective)}`] : []),
    `目标：${jsonText(input.objective)} · 最大轮数：${input.maxGoalRounds}`,
    ...automationRouteLines(input.route),
    '到期自动把目标作为后续回合发送到上述端点，直到暂停、完成或达到轮数上限。',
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
    message: '创建自动向真实模型发送提示词的日程？',
    detail: [
      `项目：${escapedText(input.project.name)} · 会话：${escapedText(input.conversationId)}`,
      `日程：${escapedText(title)}`,
      `提示词：${jsonText(prompt)}`,
      `时间：${jsonText(timing)}${rrule ? ` · RRULE ${escapedText(rrule.expression)}（${escapedText(rrule.time_zone)}）` : ''}${input.nextAt ? ` · 下次 ${escapedText(input.nextAt)}` : ''}`,
      ...schedulePolicyLines(policy),
      ...automationRouteLines(input.route),
      '到期后向上述端点发送提示词。',
    ].join('\n'),
    confirmLabel: '确认创建日程',
    cancelLabel: '取消',
  }
}

const modelSelectionText = (selection: ModelSelection): string =>
  `${escapedText(selection.provider)}/${escapedText(selection.model)}${selection.reasoningEffort ? `（${escapedText(selection.reasoningEffort)}）` : ''}`

const scheduleWorktreeLine = (worktree?: ScheduleWorktree): string => {
  if (!worktree) return 'Worktree：无'
  const days = worktree.cleanupAfterDays ?? DEFAULT_SCHEDULE_WORKTREE_CLEANUP_DAYS
  return `Worktree：${pathLabel(worktree.repository)} @ ${escapedText(worktree.from)}（启动时按当时 ref 解析；${days} 天后后台仅安全清理）`
}

const executionPolicyLine = (policy?: ScheduleExecutionPolicy): string => {
  if (!policy) return '执行策略：默认'
  const scope = policy.permissionPreset === 'read-only' ? '只读工作区' : '工作区可写'
  return `执行策略：${escapedText(policy.permissionPreset)}（${scope}）· ${escapedText(policy.approvalPolicy)}（不等待审批，需确认的操作将拒绝）`
}

const schedulePolicySummary = (policy?: SchedulePolicy): string => (policy === undefined || Object.keys(policy).length === 0 ? '无' : jsonText(policy))

const schedulePolicyLines = (policy?: SchedulePolicy): string[] => (policy === undefined || Object.keys(policy).length === 0 ? [] : [`策略：${schedulePolicySummary(policy)}`])

const schedulePolicyDiffLines = (current: SchedulePolicy | undefined, next: SchedulePolicy | undefined): string[] => {
  const before = schedulePolicySummary(current)
  const after = schedulePolicySummary(next)
  if (before === after) return before === '无' ? [] : [`策略：${before}`]
  return [`策略：${before} → ${after}`]
}

const commandTargetDetailLines = (target: ScheduleCommandTargetWish, defaultCwd?: string, projectAllowlist?: readonly string[]): string[] => [
  `目标：Shell 命令 · ${pathLabel(target.cwd ?? defaultCwd ?? '默认工作目录')} · 超时 ${target.timeoutSeconds}s · 沙箱 ${escapedText(target.permissionPreset)}`,
  networkAllowlistLine(target.networkAllowlist, projectAllowlist),
]
const commandCaveats = ['在本机沙箱执行，输出写入历史；不创建模型会话；不自动批准工具，失败不重试。']

const scriptTargetDetailLines = (target: ScheduleScriptTargetWish, defaultCwd?: string, projectAllowlist?: readonly string[]): string[] => [
  `目标：Node 脚本 · ${pathLabel(defaultCwd ?? '默认工作目录')} · 超时 ${target.timeoutSeconds}s · 沙箱 ${escapedText(target.permissionPreset)}`,
  networkAllowlistLine(target.networkAllowlist, projectAllowlist),
]
const scriptCaveats = ['在受监督 Node 沙箱执行，输出写入历史；不创建模型会话；不自动批准工具，失败不重试。']

const newSessionScheduleCaveats = ['到期后自动新建会话并发送真实模型请求；不自动批准工具或创建子 Agent。']

/** Confirmation for creating a project-level schedule that opens a new real-model session on each occurrence. */
export const scheduleNewSessionCreateConfirmation = (input: {
  project: { id: string; name: string }
  schedule: ScheduleCreate
  model: ModelSelection
  route: ConfirmedModelRouteDisplay
  worktree?: ScheduleWorktree | undefined
  executionPolicy?: ScheduleExecutionPolicy | undefined
  networkAllowlist?: NetworkAllowlist | undefined
  projectAllowlist?: readonly string[] | undefined
  nextAt?: string | undefined
}): TrustedConfirmationRequest => {
  const { title, prompt, policy, ...timing } = input.schedule
  const rrule = input.schedule.rrule
  return {
    kind: 'schedule-automation',
    title: '创建自动新建会话日程',
    message: '创建每次到期新建独立会话并自动发送真实模型请求的日程？',
    detail: [
      `项目：${escapedText(input.project.name)} · 场景：新建会话`,
      `日程：${escapedText(title)}`,
      `提示词：${jsonText(prompt)}`,
      `时间：${jsonText(timing)}${rrule ? ` · RRULE ${escapedText(rrule.expression)}（${escapedText(rrule.time_zone)}）` : ''}${input.nextAt ? ` · 下次 ${escapedText(input.nextAt)}` : ''}`,
      ...schedulePolicyLines(policy),
      `模型：${modelSelectionText(input.model)}`,
      ...automationRouteLines(input.route),
      scheduleWorktreeLine(input.worktree),
      executionPolicyLine(input.executionPolicy),
      networkAllowlistLine(input.networkAllowlist ?? input.executionPolicy?.networkAllowlist, input.projectAllowlist),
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
  projectAllowlist?: readonly string[] | undefined
  nextAt?: string | undefined
  commandDefaultCwd?: string | undefined
}): TrustedConfirmationRequest => {
  const nextTitle = input.request.title?.trim() || input.currentRecord.title
  const nextPrompt = input.request.prompt?.trim() || input.currentRecord.prompt
  const route = input.nextTarget.route
  const currentWorktree = scheduleWorktreeLine(input.currentTarget.worktree).replace('Worktree：', '')
  const nextWorktree = scheduleWorktreeLine(input.nextTarget.worktree).replace('Worktree：', '')
  return {
    kind: 'schedule-automation',
    title: '修改自动新建会话日程',
    message: '修改会新建独立会话并自动发送真实模型请求的日程？',
    detail: [
      `项目：${escapedText(input.project.name)}`,
      `日程：${escapedText(input.currentRecord.title)}${nextTitle !== input.currentRecord.title ? ` → ${escapedText(nextTitle)}` : ''}`,
      `提示词：${input.request.prompt !== undefined && input.currentRecord.prompt !== nextPrompt ? `${jsonText(input.currentRecord.prompt)} → ` : ''}${jsonText(nextPrompt)}`,
      ...(input.request.change !== undefined
        ? [
            `时间：${jsonText(input.request.change)}${input.request.change.kind === 'rrule' ? ` · RRULE ${escapedText(input.request.change.rrule.expression)}（${escapedText(input.request.change.rrule.time_zone)}）` : ''}${input.nextAt ? ` · 下次 ${escapedText(input.nextAt)}` : ''}`,
          ]
        : []),
      ...(input.nextAt && input.request.change === undefined ? [`下次：${escapedText(input.nextAt)}`] : []),
      ...(input.request.policy !== undefined || input.currentPolicy !== undefined || input.nextPolicy !== undefined
        ? schedulePolicyDiffLines(input.currentPolicy, input.request.policy !== undefined ? input.nextPolicy : (input.nextPolicy ?? input.currentPolicy))
        : []),
      `模型：${modelSelectionText(input.currentTarget.model)}${modelSelectionText(input.nextTarget.model) !== modelSelectionText(input.currentTarget.model) ? ` → ${modelSelectionText(input.nextTarget.model)}` : ''}`,
      ...automationRouteLines(route),
      `Worktree：${currentWorktree}${currentWorktree !== nextWorktree ? ` → ${nextWorktree}` : ''}`,
      executionPolicyLine(input.nextTarget.executionPolicy),
      networkAllowlistDiffLine(scheduleTargetAllowlist(input.currentTarget), scheduleTargetAllowlist(input.nextTarget), input.projectAllowlist),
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
  permissions: ProjectPermissions
  projectAllowlist?: readonly string[] | undefined
  nextScheduledAt?: string | undefined
}): TrustedConfirmationRequest => {
  const { title, prompt, ...timing } = input.record
  return {
    kind: 'schedule-automation',
    title: '重新确认并启用周期日程',
    message: '按当前模型路由与权限重新启用此周期日程？',
    detail: [
      `项目：${escapedText(input.project.name)} · 日程：${escapedText(title)}`,
      `提示词：${jsonText(prompt)}`,
      `时间：${jsonText(timing)}${input.nextScheduledAt ? ` · 下次 ${escapedText(input.nextScheduledAt)}` : ''}`,
      ...schedulePolicyLines(input.policy),
      `模型：${modelSelectionText(input.target.model)}`,
      ...automationRouteLines(input.route),
      scheduleWorktreeLine(input.target.worktree),
      executionPolicyLine(input.target.executionPolicy),
      networkAllowlistLine(scheduleTargetAllowlist(input.target), input.projectAllowlist),
      `权限：文件访问 ${input.permissions.fileAccess ? '已授权' : '未授权'}`,
      '恢复为 active，下次按新的 occurrence 计算；不补跑。',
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
  permissions: ProjectPermissions
}): TrustedConfirmationRequest => {
  const { title, prompt, ...timing } = input.record
  return {
    kind: 'schedule-automation',
    title: '重新确认并启用会话日程',
    message: '重新启用向已有会话自动发送后续回合的周期日程？',
    detail: [
      `项目：${escapedText(input.project.name)} · 会话：${escapedText(input.conversationId)}`,
      `日程：${escapedText(title)}`,
      `提示词：${jsonText(prompt)}`,
      `时间：${jsonText(timing)}${input.nextScheduledAt ? ` · 下次 ${escapedText(input.nextScheduledAt)}` : ''}`,
      ...schedulePolicyLines(input.policy),
      ...automationRouteLines(input.route),
      `权限：文件访问 ${input.permissions.fileAccess ? '已授权' : '未授权'}`,
      '恢复为 active，下次按新的 occurrence 计算；不补跑；不自动批准工具。',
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
    message: '修改会向真实模型自动发送提示词的日程？',
    detail: [
      `项目：${escapedText(input.project.name)} · 会话：${escapedText(input.conversationId)}`,
      `日程：${escapedText(input.current.title)}${nextTitle !== input.current.title ? ` → ${escapedText(nextTitle)}` : ''}`,
      `提示词：${input.request.prompt !== undefined && input.current.prompt !== nextPrompt ? `${jsonText(input.current.prompt)} → ` : ''}${jsonText(nextPrompt)}`,
      ...(input.request.change !== undefined
        ? [
            `时间：${jsonText(input.request.change)}${input.request.change.kind === 'rrule' ? ` · RRULE ${escapedText(input.request.change.rrule.expression)}（${escapedText(input.request.change.rrule.time_zone)}）` : ''}${input.nextAt ? ` · 下次 ${escapedText(input.nextAt)}` : ''}`,
          ]
        : []),
      ...(input.nextAt && input.request.change === undefined ? [`下次：${escapedText(input.nextAt)}`] : []),
      ...(input.request.policy !== undefined || input.currentPolicy !== undefined || input.nextPolicy !== undefined
        ? schedulePolicyDiffLines(input.currentPolicy, input.request.policy !== undefined ? input.nextPolicy : (input.nextPolicy ?? input.currentPolicy))
        : []),
      ...automationRouteLines(input.route),
      '到期后发送提示词。',
    ].join('\n'),
    confirmLabel: '确认修改日程',
    cancelLabel: '取消',
  }
}

const targetDetailLines = (target: ScheduleTargetWish, route?: ConfirmedModelRouteDisplay, commandDefaultCwd?: string, projectAllowlist?: readonly string[]): string[] => {
  if (target.kind === 'session') return [`目标：已有会话 ${escapedText(target.sessionId)}`]
  if (target.kind === 'command') return commandTargetDetailLines(target, commandDefaultCwd, projectAllowlist)
  if (target.kind === 'script') return scriptTargetDetailLines(target, commandDefaultCwd, projectAllowlist)
  return [
    `目标：新建会话 · 模型 ${modelSelectionText(target.model)}`,
    ...(route ? automationRouteLines(route) : []),
    scheduleWorktreeLine(target.worktree),
    executionPolicyLine(target.executionPolicy),
    networkAllowlistLine(scheduleTargetAllowlist(target), projectAllowlist),
  ]
}

/** Confirmation for immediately running one active schedule outside its committed occurrence. */
export const scheduleRunConfirmation = (input: {
  project: { id: string; name: string }
  record: ScheduleRecord
  target: ScheduleTarget
  policy?: SchedulePolicy | undefined
  route?: ConfirmedModelRouteDisplay
  permissions: ProjectPermissions
  conversationId?: string
  sessionId?: string
  commandDefaultCwd?: string | undefined
  projectAllowlist?: readonly string[] | undefined
}): TrustedConfirmationRequest => {
  const { title, prompt, ...timing } = input.record
  const command = input.target.kind === 'command'
  const script = input.target.kind === 'script'
  return {
    kind: 'schedule-automation',
    title: command ? '立即运行固定 Shell 命令日程' : script ? '立即运行固定脚本日程' : '立即运行日程',
    message: command ? '立即在本机沙箱执行此固定 Shell 命令？' : script ? '立即在受监督 Node 沙箱执行此固定脚本？' : '立即运行此日程并向真实模型发送提示词？',
    detail: [
      `项目：${escapedText(input.project.name)} · 日程：${escapedText(title)}`,
      `内容：${jsonText(prompt)}`,
      `时间：${jsonText(timing)}`,
      ...schedulePolicyLines(input.policy),
      ...targetDetailLines(input.target, input.route, input.commandDefaultCwd, input.projectAllowlist),
      command || script ? `权限：文件访问 ${input.permissions.fileAccess ? '已授权' : '未授权'}` : `权限：文件访问 ${input.permissions.fileAccess ? '已授权' : '未授权'}`,
      command
        ? '立即在本机沙箱执行一次；不改变原计划；不自动批准工具，失败不重试。'
        : script
          ? '立即在受监督 Node 沙箱执行一次；不改变原计划；不自动批准工具，失败不重试。'
          : input.target.kind === 'session'
            ? '立即向已有会话发送后续回合，并将提示词发给真实模型；不自动批准工具。'
            : '立即新建独立会话并发送提示词；不改变原计划；不自动批准工具。',
      '一次性日程会立即置为 inactive；周期日程仅额外运行一次，不改变原计划；手动运行不计入 maxRuns。',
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
  projectAllowlist?: readonly string[] | undefined
}): TrustedConfirmationRequest => {
  const { title, prompt, ...timing } = input.record
  return {
    kind: 'schedule-automation',
    title: '暂停周期日程',
    message: '暂停此周期日程？暂停后不再自动运行。',
    detail: [
      `项目：${escapedText(input.project.name)} · 日程：${escapedText(title)}`,
      `内容：${jsonText(prompt)}`,
      `时间：${jsonText(timing)}`,
      ...schedulePolicyLines(input.policy),
      ...targetDetailLines(input.target, undefined, input.commandDefaultCwd, input.projectAllowlist),
      '暂停后不再自动运行；下次计划不复位，恢复需重新确认。',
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
  projectAllowlist?: readonly string[] | undefined
}): TrustedConfirmationRequest => {
  const { title, prompt } = input.record
  return {
    kind: 'schedule-automation',
    title: '删除日程',
    message: '删除此日程？投递记录与运行历史会保留。',
    detail: [
      `项目：${escapedText(input.project.name)} · 日程：${escapedText(title)}`,
      `内容：${jsonText(prompt)}`,
      ...(input.policy !== undefined ? schedulePolicyLines(input.policy) : []),
      ...targetDetailLines(input.target, undefined, input.commandDefaultCwd, input.projectAllowlist),
      '删除后不再运行；运行历史保留。',
    ].join('\n'),
    confirmLabel: '确认删除日程',
    cancelLabel: '取消',
  }
}

const projectsLines = (projects: readonly { id: string; name: string }[]): string[] => [`项目（${projects.length}）：${projects.map((project) => escapedText(project.name)).join('、')}`]

/** Confirmation for creating copies of one schedule across multiple projects. */
export const scheduleGroupCreateConfirmation = (input: {
  projects: readonly { id: string; name: string; networkAllowlist: readonly string[] }[]
  schedule: ScheduleCreate
  model: ModelSelection
  route: ConfirmedModelRouteDisplay
  executionPolicy?: ScheduleExecutionPolicy | undefined
  networkAllowlist?: NetworkAllowlist | undefined
  nextAt?: string | undefined
}): TrustedConfirmationRequest => {
  const { title, prompt, policy, ...timing } = input.schedule
  const rrule = input.schedule.rrule
  return {
    kind: 'schedule-automation',
    title: '创建多项目自动新建会话日程',
    message: '在多个项目中分别创建独立会话并自动发送真实模型请求的日程？',
    detail: [
      ...projectsLines(input.projects),
      '目标：每个项目独立新建会话；不支持 Worktree',
      `日程：${escapedText(title)}`,
      `提示词：${jsonText(prompt)}`,
      `时间：${jsonText(timing)}${rrule ? ` · RRULE ${escapedText(rrule.expression)}（${escapedText(rrule.time_zone)}）` : ''}${input.nextAt ? ` · 下次 ${escapedText(input.nextAt)}` : ''}`,
      ...schedulePolicyLines(policy),
      `模型：${modelSelectionText(input.model)}`,
      ...automationRouteLines(input.route),
      executionPolicyLine(input.executionPolicy),
      input.networkAllowlist !== undefined
        ? networkAllowlistLine(input.networkAllowlist)
        : `网络白名单：保存时按各项目当前白名单快照（${input.projects.map((project): string => `${escapedText(project.name)}：${networkAllowlistText(project.networkAllowlist)}`).join('；')}）（之后项目白名单变化不自动生效；${networkBoundarySuffix}）`,
      ...newSessionScheduleCaveats,
    ].join('\n'),
    confirmLabel: '确认创建多项目日程',
    cancelLabel: '取消',
  }
}

const policySummaryText = (policy?: ScheduleExecutionPolicy): string => (policy ? `${policy.permissionPreset}/${policy.approvalPolicy}` : '未指定')

const targetSummaryText = (target: ScheduleTargetWish): string =>
  target.kind === 'session'
    ? `已有会话 ${escapedText(target.sessionId)}`
    : target.kind === 'command'
      ? `Shell 命令 · ${pathLabel(target.cwd ?? '默认工作目录')} · 超时 ${target.timeoutSeconds}s · ${escapedText(target.permissionPreset)}`
      : target.kind === 'script'
        ? `Node 脚本 · 超时 ${target.timeoutSeconds}s · ${escapedText(target.permissionPreset)}`
        : `新建会话 · ${modelSelectionText(target.model)} · ${escapedText(policySummaryText(target.executionPolicy))}`

/** Confirmation for updating every copy in a multi-project schedule group. */
export const scheduleGroupUpdateConfirmation = (input: {
  projects: readonly { id: string; name: string; networkAllowlist?: readonly string[] | undefined }[]
  replicas?: readonly {
    projectId: string
    projectName: string
    recordId: string
    model?: { provider: string; model: string } | undefined
    networkAllowlist?: readonly string[] | undefined
  }[]
  sourceProjectId: string
  groupId: string
  currentRecord: ScheduleRecord
  currentTarget?: ScheduleNewSessionTarget | undefined
  currentPolicy?: SchedulePolicy | undefined
  request: ScheduleUpdate
  nextTarget: ScheduleNewSessionTargetWish & { route: ModelRouteState }
  nextPolicy?: SchedulePolicy | undefined
  nextAt?: string | undefined
}): TrustedConfirmationRequest => {
  const nextTitle = input.request.title?.trim() || input.currentRecord.title
  const nextPrompt = input.request.prompt?.trim() || input.currentRecord.prompt
  return {
    kind: 'schedule-automation',
    title: '修改多项目自动新建会话日程',
    message: '统一修改该多项目日程组的所有副本？',
    detail: [
      ...projectsLines(input.projects),
      ...(input.replicas
        ? [
            `副本：${input.replicas.map((replica) => `${escapedText(replica.projectName)}${replica.model ? `（${modelSelectionText(replica.model)}）` : ''}${replica.networkAllowlist ? `（网络快照：${networkAllowlistText(replica.networkAllowlist)}）` : ''}`).join('；')}`,
          ]
        : []),
      `日程：${escapedText(input.currentRecord.title)}${nextTitle !== input.currentRecord.title ? ` → ${escapedText(nextTitle)}` : ''}`,
      `提示词：${input.request.prompt !== undefined && input.currentRecord.prompt !== nextPrompt ? `${jsonText(input.currentRecord.prompt)} → ` : ''}${jsonText(nextPrompt)}`,
      ...(input.request.change !== undefined
        ? [
            `时间：${jsonText(input.request.change)}${input.request.change.kind === 'rrule' ? ` · RRULE ${escapedText(input.request.change.rrule.expression)}（${escapedText(input.request.change.rrule.time_zone)}）` : ''}${input.nextAt ? ` · 下次 ${escapedText(input.nextAt)}` : ''}`,
          ]
        : []),
      ...(input.nextAt && input.request.change === undefined ? [`下次：${escapedText(input.nextAt)}`] : []),
      ...(input.request.policy !== undefined || input.currentPolicy !== undefined || input.nextPolicy !== undefined
        ? schedulePolicyDiffLines(input.currentPolicy, input.request.policy !== undefined ? input.nextPolicy : (input.nextPolicy ?? input.currentPolicy))
        : []),
      ...(input.currentTarget
        ? [
            `模型：${modelSelectionText(input.currentTarget.model)}${modelSelectionText(input.nextTarget.model) !== modelSelectionText(input.currentTarget.model) ? ` → ${modelSelectionText(input.nextTarget.model)}` : ''}`,
          ]
        : [`模型：${modelSelectionText(input.nextTarget.model)}`]),
      ...automationRouteLines(input.nextTarget.route),
      executionPolicyLine(input.nextTarget.executionPolicy),
      (() => {
        const requested = input.request.target ? scheduleTargetAllowlist(input.request.target) : undefined
        if (requested === undefined) return `网络白名单：保留各副本现有网络白名单快照（不改变、不重算；${networkBoundarySuffix}）`
        const unified = scheduleTargetAllowlist(input.nextTarget) ?? requested
        return `网络白名单：各副本将统一为 ${networkAllowlistText(unified)}（将覆盖全部副本；${networkBoundarySuffix}）`
      })(),
      '将同步更新组内所有副本；任一项目不可用时整体拒绝。',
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
  message: '删除该多项目日程组的所有项目副本？运行历史会保留。',
  detail: [
    `项目：${input.projects.map((project) => escapedText(project.name)).join('、')}`,
    `副本：${input.totalTasks} 个 · ${input.projects.map((project) => `${escapedText(project.name)}（${project.replicas.length}）`).join('、')}`,
    '将删除组内全部副本；运行历史保留。',
  ].join('\n'),
  confirmLabel: '确认删除多项目日程组',
  cancelLabel: '取消',
})

const eventFilterText = (filter: unknown): string => (filter === undefined ? '无过滤' : jsonText(filter))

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
  target: ScheduleTargetWish
  route?: ConfirmedModelRouteDisplay
  currentPolicy?: SchedulePolicy | undefined
  policy?: SchedulePolicy | undefined
  policyCleared?: boolean | undefined
  defaultCwd?: string | undefined
  permissions: ProjectPermissions
  projectAllowlist?: readonly string[] | undefined
}): TrustedConfirmationRequest => {
  const processTarget = input.target.kind === 'command' || input.target.kind === 'script'
  return {
    kind: 'schedule-automation',
    title: input.operation === 'create' ? '创建 MCP 事件触发器' : '修改 MCP 事件触发器',
    message:
      input.operation === 'create'
        ? processTarget
          ? `创建会在 MCP 推送匹配事件时于本机沙箱执行${input.target.kind === 'script' ? '固定脚本' : '固定 Shell 命令'}的触发器？`
          : '创建会在 MCP 推送匹配事件时自动发送真实模型请求的触发器？'
        : '修改 MCP 事件触发器？',
    detail: [
      `项目：${escapedText(input.project.name)}${input.current ? ` · 触发器：${escapedText(input.current.title)} → ${escapedText(input.title)}` : ` · 触发器：${escapedText(input.title)}`}`,
      `状态：${escapedText(input.current ? `${input.current.status} → ${input.nextStatus ?? input.current.status}` : (input.nextStatus ?? 'active'))} · 事件：${escapedText(input.serverName)}/${escapedText(input.method)}${input.current && eventFilterText(input.current.filter) !== eventFilterText(input.filter) ? `（过滤：${eventFilterText(input.current.filter)} → ${eventFilterText(input.filter)}）` : `（过滤：${eventFilterText(input.filter)}）`}`,
      `内容：${input.current && input.current.prompt !== input.prompt ? `${jsonText(input.current.prompt)} → ` : ''}${jsonText(input.prompt)}`,
      ...(input.current
        ? schedulePolicyDiffLines(input.currentPolicy, input.policyCleared === true ? undefined : input.policy !== undefined ? input.policy : (input.currentPolicy ?? input.current?.policy))
        : schedulePolicyLines(input.policy)),
      ...(input.current && targetSummaryText(input.current.target) !== targetSummaryText(input.target)
        ? [`目标：${targetSummaryText(input.current.target)} → ${targetSummaryText(input.target)}`]
        : []),
      ...(input.current && !sameNetworkAllowlist(scheduleTargetAllowlist(input.current.target), scheduleTargetAllowlist(input.target))
        ? [networkAllowlistDiffLine(scheduleTargetAllowlist(input.current.target), scheduleTargetAllowlist(input.target), input.projectAllowlist)]
        : []),
      ...targetDetailLines(input.target, input.route, input.defaultCwd, input.projectAllowlist),
      processTarget ? `权限：文件访问 ${input.permissions.fileAccess ? '已授权' : '未授权'}` : `权限：文件访问 ${input.permissions.fileAccess ? '已授权' : '未授权'}`,
      processTarget
        ? `匹配事件时在${input.target.kind === 'script' ? '受监督 Node 沙箱执行脚本' : '本机沙箱执行 Shell 命令'}，不创建模型会话，输出写入历史；事件内容不会注入且视为不可信数据，不自动批准工具，失败不重试。`
        : '匹配事件时创建独立会话或发送后续回合；事件内容视为不可信数据，不自动批准工具。',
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
  projectAllowlist?: readonly string[] | undefined
}): TrustedConfirmationRequest => ({
  kind: 'schedule-automation',
  title: '删除 MCP 事件触发器',
  message: '删除此 MCP 事件触发器？运行历史会保留。',
  detail: [
    `项目：${escapedText(input.project.name)} · 触发器：${escapedText(input.trigger.title)}`,
    `事件：${escapedText(input.trigger.serverName)}/${escapedText(input.trigger.method)}（过滤：${eventFilterText(input.trigger.filter)}）`,
    `内容：${jsonText(input.trigger.prompt)}`,
    ...targetDetailLines(input.trigger.target, undefined, input.defaultCwd, input.projectAllowlist),
    ...(input.trigger.policy !== undefined ? schedulePolicyLines(input.trigger.policy) : []),
    '删除后不再触发；运行历史保留。',
  ].join('\n'),
  confirmLabel: '确认删除事件触发器',
  cancelLabel: '取消',
})

const commandCwdLine = (target: ScheduleCommandTargetWish, defaultCwd?: string): string => pathLabel(target.cwd ?? defaultCwd ?? '默认工作目录')

/** Confirmation for creating a fixed shell command schedule. */
export const scheduleCommandCreateConfirmation = (input: {
  project: { id: string; name: string }
  schedule: ScheduleCreate
  target: ScheduleCommandTargetWish
  permissions?: ProjectPermissions | undefined
  defaultCwd?: string | undefined
  projectAllowlist?: readonly string[] | undefined
  nextAt?: string | undefined
}): TrustedConfirmationRequest => {
  const { title, prompt, policy, ...timing } = input.schedule
  const rrule = input.schedule.rrule
  return {
    kind: 'schedule-automation',
    title: '创建固定 Shell 命令日程',
    message: '创建在本机沙箱执行固定 Shell 命令的日程？',
    detail: [
      `项目：${escapedText(input.project.name)} · 日程：${escapedText(title)}`,
      `命令：${jsonText(prompt)}`,
      `时间：${jsonText(timing)}${rrule ? ` · RRULE ${escapedText(rrule.expression)}（${escapedText(rrule.time_zone)}）` : ''}${input.nextAt ? ` · 下次 ${escapedText(input.nextAt)}` : ''}`,
      ...schedulePolicyLines(policy),
      ...commandTargetDetailLines(input.target, input.defaultCwd, input.projectAllowlist),
      `权限：文件访问 ${input.permissions ? (input.permissions.fileAccess ? '已授权' : '未授权') : '创建时校验'}`,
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
  currentTarget: ScheduleCommandTargetWish
  currentPolicy?: SchedulePolicy | undefined
  request: ScheduleUpdate
  nextTarget: ScheduleCommandTargetWish
  nextPolicy?: SchedulePolicy | undefined
  permissions?: ProjectPermissions | undefined
  defaultCwd?: string | undefined
  projectAllowlist?: readonly string[] | undefined
  nextAt?: string | undefined
}): TrustedConfirmationRequest => {
  const nextTitle = input.request.title?.trim() || input.currentRecord.title
  const nextPrompt = input.request.prompt?.trim() || input.currentRecord.prompt
  return {
    kind: 'schedule-automation',
    title: '修改固定 Shell 命令日程',
    message: '修改在本机沙箱执行固定 Shell 命令的日程？',
    detail: [
      `项目：${escapedText(input.project.name)}`,
      `日程：${escapedText(input.currentRecord.title)}${nextTitle !== input.currentRecord.title ? ` → ${escapedText(nextTitle)}` : ''}`,
      `命令：${input.request.prompt !== undefined && input.currentRecord.prompt !== nextPrompt ? `${jsonText(input.currentRecord.prompt)} → ` : ''}${jsonText(nextPrompt)}`,
      ...(input.request.change !== undefined
        ? [
            `时间：${jsonText(input.request.change)}${input.request.change.kind === 'rrule' ? ` · RRULE ${escapedText(input.request.change.rrule.expression)}（${escapedText(input.request.change.rrule.time_zone)}）` : ''}${input.nextAt ? ` · 下次 ${escapedText(input.nextAt)}` : ''}`,
          ]
        : []),
      ...(input.nextAt && input.request.change === undefined ? [`下次：${escapedText(input.nextAt)}`] : []),
      ...schedulePolicyDiffLines(input.currentPolicy, input.request.policy !== undefined ? input.nextPolicy : (input.nextPolicy ?? input.currentPolicy)),
      `工作目录：${commandCwdLine(input.currentTarget, input.defaultCwd)}${commandCwdLine(input.currentTarget, input.defaultCwd) !== commandCwdLine(input.nextTarget, input.defaultCwd) ? ` → ${commandCwdLine(input.nextTarget, input.defaultCwd)}` : ''}`,
      `超时：${input.currentTarget.timeoutSeconds}s${input.currentTarget.timeoutSeconds !== input.nextTarget.timeoutSeconds ? ` → ${input.nextTarget.timeoutSeconds}s` : ''} · 沙箱 ${escapedText(input.currentTarget.permissionPreset)}${input.currentTarget.permissionPreset !== input.nextTarget.permissionPreset ? ` → ${escapedText(input.nextTarget.permissionPreset)}` : ''}`,
      networkAllowlistDiffLine(input.currentTarget.networkAllowlist, input.nextTarget.networkAllowlist, input.projectAllowlist),
      ...(input.permissions ? [`权限：文件访问 ${input.permissions.fileAccess ? '已授权' : '未授权'}`] : []),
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
  target: ScheduleCommandTargetWish
  policy?: SchedulePolicy | undefined
  permissions: ProjectPermissions
  defaultCwd?: string | undefined
  projectAllowlist?: readonly string[] | undefined
  nextScheduledAt?: string | undefined
}): TrustedConfirmationRequest => {
  const { title, prompt, ...timing } = input.record
  return {
    kind: 'schedule-automation',
    title: '重新确认并启用固定 Shell 命令日程',
    message: '重新启用在本机沙箱执行固定 Shell 命令的周期日程？',
    detail: [
      `项目：${escapedText(input.project.name)} · 日程：${escapedText(title)}`,
      `命令：${jsonText(prompt)}`,
      `时间：${jsonText(timing)}${input.nextScheduledAt ? ` · 下次 ${escapedText(input.nextScheduledAt)}` : ''}`,
      ...schedulePolicyLines(input.policy),
      ...commandTargetDetailLines(input.target, input.defaultCwd, input.projectAllowlist),
      `权限：文件访问 ${input.permissions.fileAccess ? '已授权' : '未授权'}`,
      '恢复为 active，下次按新的 occurrence 计算；不补跑。',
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
  target: ScheduleScriptTargetWish
  permissions?: ProjectPermissions | undefined
  defaultCwd?: string | undefined
  projectAllowlist?: readonly string[] | undefined
  nextAt?: string | undefined
}): TrustedConfirmationRequest => {
  const { title, prompt, policy, ...timing } = input.schedule
  const rrule = input.schedule.rrule
  return {
    kind: 'schedule-automation',
    title: '创建固定脚本日程',
    message: '创建在受监督 Node 沙箱执行固定脚本的日程？',
    detail: [
      `项目：${escapedText(input.project.name)} · 日程：${escapedText(title)}`,
      `脚本：${jsonText(prompt)}`,
      `时间：${jsonText(timing)}${rrule ? ` · RRULE ${escapedText(rrule.expression)}（${escapedText(rrule.time_zone)}）` : ''}${input.nextAt ? ` · 下次 ${escapedText(input.nextAt)}` : ''}`,
      ...schedulePolicyLines(policy),
      ...scriptTargetDetailLines(input.target, input.defaultCwd, input.projectAllowlist),
      `权限：文件访问 ${input.permissions ? (input.permissions.fileAccess ? '已授权' : '未授权') : '创建时校验'}`,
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
  currentTarget: ScheduleScriptTargetWish
  currentPolicy?: SchedulePolicy | undefined
  request: ScheduleUpdate
  nextTarget: ScheduleScriptTargetWish
  nextPolicy?: SchedulePolicy | undefined
  permissions?: ProjectPermissions | undefined
  defaultCwd?: string | undefined
  projectAllowlist?: readonly string[] | undefined
  nextAt?: string | undefined
}): TrustedConfirmationRequest => {
  const nextTitle = input.request.title?.trim() || input.currentRecord.title
  const nextPrompt = input.request.prompt?.trim() || input.currentRecord.prompt
  return {
    kind: 'schedule-automation',
    title: '修改固定脚本日程',
    message: '修改在受监督 Node 沙箱执行固定脚本的日程？',
    detail: [
      `项目：${escapedText(input.project.name)}`,
      `日程：${escapedText(input.currentRecord.title)}${nextTitle !== input.currentRecord.title ? ` → ${escapedText(nextTitle)}` : ''}`,
      `脚本：${input.request.prompt !== undefined && input.currentRecord.prompt !== nextPrompt ? `${jsonText(input.currentRecord.prompt)} → ` : ''}${jsonText(nextPrompt)}`,
      ...(input.request.change !== undefined
        ? [
            `时间：${jsonText(input.request.change)}${input.request.change.kind === 'rrule' ? ` · RRULE ${escapedText(input.request.change.rrule.expression)}（${escapedText(input.request.change.rrule.time_zone)}）` : ''}${input.nextAt ? ` · 下次 ${escapedText(input.nextAt)}` : ''}`,
          ]
        : []),
      ...(input.nextAt && input.request.change === undefined ? [`下次：${escapedText(input.nextAt)}`] : []),
      ...schedulePolicyDiffLines(input.currentPolicy, input.request.policy !== undefined ? input.nextPolicy : (input.nextPolicy ?? input.currentPolicy)),
      `工作目录：${pathLabel(input.defaultCwd ?? '默认工作目录')}`,
      `超时：${input.currentTarget.timeoutSeconds}s${input.currentTarget.timeoutSeconds !== input.nextTarget.timeoutSeconds ? ` → ${input.nextTarget.timeoutSeconds}s` : ''} · 沙箱 ${escapedText(input.currentTarget.permissionPreset)}${input.currentTarget.permissionPreset !== input.nextTarget.permissionPreset ? ` → ${escapedText(input.nextTarget.permissionPreset)}` : ''}`,
      networkAllowlistDiffLine(input.currentTarget.networkAllowlist, input.nextTarget.networkAllowlist, input.projectAllowlist),
      ...(input.permissions ? [`权限：文件访问 ${input.permissions.fileAccess ? '已授权' : '未授权'}`] : []),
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
  target: ScheduleScriptTargetWish
  policy?: SchedulePolicy | undefined
  permissions: ProjectPermissions
  defaultCwd?: string | undefined
  projectAllowlist?: readonly string[] | undefined
  nextScheduledAt?: string | undefined
}): TrustedConfirmationRequest => {
  const { title, prompt, ...timing } = input.record
  return {
    kind: 'schedule-automation',
    title: '重新确认并启用固定脚本日程',
    message: '重新启用受监督 Node 沙箱执行固定脚本的周期日程？',
    detail: [
      `项目：${escapedText(input.project.name)} · 日程：${escapedText(title)}`,
      `脚本：${jsonText(prompt)}`,
      `时间：${jsonText(timing)}${input.nextScheduledAt ? ` · 下次 ${escapedText(input.nextScheduledAt)}` : ''}`,
      ...schedulePolicyLines(input.policy),
      ...scriptTargetDetailLines(input.target, input.defaultCwd, input.projectAllowlist),
      `权限：文件访问 ${input.permissions.fileAccess ? '已授权' : '未授权'}`,
      '恢复为 active，下次按新的 occurrence 计算；不补跑。',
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
  message: '尝试清理此日程运行创建的工作区？',
  detail: [
    `项目：${escapedText(input.project.name)} · 状态：${escapedText(input.taskPhase ?? '未知')}`,
    `工作区：${pathLabel(input.worktree.path ?? '未知')} · 分支：${escapedText(input.worktree.branch ?? '未知')}${input.worktree.repositoryRoot ? ` · 仓库：${pathLabel(input.worktree.repositoryRoot)}` : ''}`,
    '仅在任务已结束、工作区干净、HEAD 匹配且分支已合并时清理；否则保留现场。',
  ].join('\n'),
  confirmLabel: '确认清理 Worktree',
  cancelLabel: '取消',
})
