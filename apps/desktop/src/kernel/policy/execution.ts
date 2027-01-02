/**
 * Module: kernel/policy/execution
 * Responsibility: authority-change predicates and confirmations for execution settings, local permissions and approvals.
 * Boundary: pure functions over shared DTOs.
 */
import { canonicalJson } from '@workspace/shared/common'
import { resolvePtcSettings } from '@workspace/shared/capabilities'
import { isNetworkAllowlistExpansion, type ApprovalPolicy, type ExecutionSettings, type OperationApproval, type PermissionPreset } from '@workspace/shared/tasks'
import type { AutomationApiSettings, AutomationApiView } from '@workspace/shared/shell'
import { escapedText, existingFileAccessLines, jsonText, type FileAccessReenableContext, type ProjectPermissions, type TrustedConfirmationRequest } from './shared.ts'

const presetRank: Record<PermissionPreset, number> = {
  'read-only': 0,
  'workspace-write': 1,
  'danger-full-access': 2,
}

const effectivePreset = (settings: ExecutionSettings): PermissionPreset => settings.permissionPreset ?? 'workspace-write'

/** Match operation-approvals initialization: danger-full-access defaults to approvalPolicy=never when omitted. */
const effectiveApprovalPolicy = (settings: ExecutionSettings): ApprovalPolicy => settings.approvalPolicy ?? (effectivePreset(settings) === 'danger-full-access' ? 'never' : 'ask')

/** Renderer may keep or lower execution authority, never grant the unsandboxed preset or never-ask policy itself. */
export const requiresExecutionSettingsConfirmation = (previous: ExecutionSettings, next: ExecutionSettings): boolean => {
  const previousPreset = effectivePreset(previous)
  const nextPreset = effectivePreset(next)
  if (presetRank[nextPreset] > presetRank[previousPreset]) return true
  if (effectiveApprovalPolicy(next) === 'never' && effectiveApprovalPolicy(previous) !== 'never') return true
  if (next.browserEnabled === true && previous.browserEnabled !== true) return true
  if (canonicalJson(resolvePtcSettings(next.ptc)) !== canonicalJson(resolvePtcSettings(previous.ptc))) return true
  return false
}

const describeExecutionSettingsEscalation = (previous: ExecutionSettings, next: ExecutionSettings): string => {
  const previousPreset = effectivePreset(previous)
  const nextPreset = effectivePreset(next)
  const previousPolicy = effectiveApprovalPolicy(previous)
  const nextPolicy = effectiveApprovalPolicy(next)
  const ptcChanged = canonicalJson(resolvePtcSettings(previous.ptc)) !== canonicalJson(resolvePtcSettings(next.ptc))
  const browserChanged = previous.browserEnabled === true ? next.browserEnabled !== true : next.browserEnabled === true
  return [
    `权限预设：${previousPreset} → ${nextPreset}`,
    `审批策略：${previousPolicy} → ${nextPolicy}`,
    `浏览器：${previous.browserEnabled === true ? '开' : '关'} → ${next.browserEnabled === true ? '开' : '关'}`,
    `子代理：并发 ${next.maxActiveSubagents} · 深度 ${next.maxDepth}`,
    ...(ptcChanged ? [`PTC：${jsonText(resolvePtcSettings(next.ptc))}`] : []),
    ...(nextPreset === 'danger-full-access' && previousPreset !== 'danger-full-access' ? ['danger-full-access 关闭 shell 文件沙箱与网络限制，并绕过内置敏感路径读取拒绝，可能跳过需审批操作。'] : []),
    ...(nextPolicy === 'never' && previousPolicy !== 'never' ? ['never 策略会改变审批请求的默认处置。'] : []),
    ...(browserChanged ? ['将启用真实浏览器工具。'] : []),
    ...(ptcChanged ? ['PTC 允许模型生成脚本调用已授权工具。'] : []),
  ].join('\n')
}

const permissionLabels: Record<keyof ProjectPermissions, string> = {
  fileAccess: '文件访问',
}

/** Newly enabled local permissions expand project authority and require a main-owned confirmation. */
export const requiresLocalPermissionsConfirmation = (previous: ProjectPermissions, next: ProjectPermissions): boolean =>
  (Object.keys(permissionLabels) as (keyof ProjectPermissions)[]).some((key) => !previous[key] && next[key])

const describeLocalPermissionsEscalation = (previous: ProjectPermissions, next: ProjectPermissions, existing?: FileAccessReenableContext): string => {
  const enabled = (Object.keys(permissionLabels) as (keyof ProjectPermissions)[]).filter((key) => !previous[key] && next[key]).map((key) => permissionLabels[key])
  const active = (Object.keys(permissionLabels) as (keyof ProjectPermissions)[]).filter((key) => next[key]).map((key) => permissionLabels[key])
  const reenablingFileAccess = !previous.fileAccess && next.fileAccess
  return [`本次启用：${enabled.join('、')}`, `当前启用：${active.join('、') || '无'}`, ...(reenablingFileAccess ? existingFileAccessLines(existing) : [])].join('\n')
}

/** Expanding a network allowlist adds reachable hosts and requires a main-owned confirmation. */
export const requiresNetworkAllowlistConfirmation = (previous: readonly string[], next: readonly string[]): boolean => isNetworkAllowlistExpansion(previous, next)

const allowlistText = (values: readonly string[]): string => (values.length === 0 ? '无（默认断网）' : values.map(escapedText).join('、'))

/** Confirmation for a project/task allowlist expansion; shows the exact host lists and main-only ownership. */
export const networkAllowlistConfirmation = (input: {
  scope: 'project' | 'session' | 'schedule'
  project: { id: string; name?: string }
  taskId?: string
  conversationId?: string
  sessionId?: string
  previous: readonly string[]
  next: readonly string[]
  policyChange?: { previous: ApprovalPolicy; next: ApprovalPolicy }
  extraLines?: readonly string[]
}): TrustedConfirmationRequest => {
  const scopeLabel = input.scope === 'project' ? '项目' : input.scope === 'session' ? '任务' : '日程'
  const message =
    input.scope === 'project'
      ? `为项目「${escapedText(input.project.name ?? input.project.id)}」扩大网络访问白名单？`
      : input.scope === 'session'
        ? '扩大任务的网络访问白名单？'
        : '扩大日程的网络访问白名单？'
  return {
    kind: 'network-allowlist',
    title: `扩大${scopeLabel}网络白名单`,
    message,
    detail: [
      `项目：${escapedText(input.project.name ?? input.project.id)}（${escapedText(input.project.id)}）`,
      ...(input.taskId ? [`任务：${escapedText(input.taskId)}`] : []),
      ...(input.conversationId ? [`会话：${escapedText(input.conversationId)}`] : []),
      ...(input.sessionId ? [`执行会话：${escapedText(input.sessionId)}`] : []),
      ...(input.policyChange ? [`审批策略：${input.policyChange.previous} → ${input.policyChange.next}`] : []),
      `原网络白名单：${allowlistText(input.previous)}`,
      `新网络白名单：${allowlistText(input.next)}`,
      ...(input.extraLines ?? []).map(escapedText),
      '受限模式默认断网；仅新白名单列出的域名可访问，本次将扩大网络访问范围。',
      '网络白名单仅由主进程持有，项目内文件（包括项目配置）不能修改。',
    ].join('\n'),
    confirmLabel: '确认扩大网络访问',
    cancelLabel: '取消',
  }
}

/** Switching a session to approvalPolicy=never is an authority change, never a renderer-only setting. */
export const requiresApprovalPolicyConfirmation = (previous: ApprovalPolicy | undefined, next: ApprovalPolicy): boolean => next === 'never' && previous !== 'never'

/** Confirmation for relaxing the operation approval policy to never. */
export const approvalPolicyConfirmation = (
  policy: ApprovalPolicy,
  context: { projectId: string; projectName?: string; conversationId: string; sessionId: string; previousPolicy?: ApprovalPolicy },
): TrustedConfirmationRequest => ({
  kind: 'approval-policy',
  title: '修改会话审批策略',
  message: `将会话审批策略改为 ${policy}？`,
  detail: [
    `项目：${escapedText(context.projectName ?? '（未知名称）')}`,
    `会话：${escapedText(context.conversationId)}`,
    ...(context.previousPolicy ? [`策略：${context.previousPolicy} → ${policy}`] : []),
  ].join('\n'),
  confirmLabel: '确认修改策略',
  cancelLabel: '取消',
})

/** Confirmation listing authority-expanding execution setting changes. */
export const executionSettingsConfirmation = (previous: ExecutionSettings, next: ExecutionSettings): TrustedConfirmationRequest => ({
  kind: 'execution-settings',
  title: '提升新会话执行权限',
  message: '保存会提升执行权限的设置？',
  detail: describeExecutionSettingsEscalation(previous, next),
  confirmLabel: '确认提升权限',
  cancelLabel: '取消',
})

/** Confirmation for enabling project file access. */
export const localPermissionsConfirmation = (
  project: { id: string; name: string },
  previous: ProjectPermissions,
  next: ProjectPermissions,
  existing?: FileAccessReenableContext,
): TrustedConfirmationRequest => ({
  kind: 'local-permissions',
  title: '扩大项目授权',
  message: `为项目「${escapedText(project.name)}」启用新的本机授权？`,
  detail: [`项目：${escapedText(project.name)}`, describeLocalPermissionsEscalation(previous, next, existing)].join('\n'),
  confirmLabel: '确认启用授权',
  cancelLabel: '取消',
})

/** Trusted approval must show the exact arguments and command the broker will execute; never truncate security-relevant fields. */
export const operationApprovalConfirmation = (approval: OperationApproval): TrustedConfirmationRequest => ({
  kind: 'operation-approval',
  title: '批准本次操作',
  message: escapedText(approval.request.operation),
  detail: [
    `项目：${escapedText(approval.projectId)} · 会话：${escapedText(approval.conversationId)}`,
    `目标：${escapedText(approval.request.target)} · 范围：${escapedText(approval.request.scope)}`,
    `权限：${approval.request.permissions.map(escapedText).join('、')}`,
    `原因：${escapedText(approval.request.reason)} · 工具：${escapedText(approval.toolName)}`,
    `参数：${jsonText(approval.arguments)}`,
    ...(approval.request.execution ? [`执行：${jsonText(approval.request.execution)}`] : []),
    '请求可能受不可信内容影响，请核对目标与参数。',
  ].join('\n'),
  confirmLabel: '允许本次',
  cancelLabel: '拒绝',
})

/** Enabling, changing the listen port, rotating the token or restoring a missing token require native confirmation. */
export const requiresAutomationApiConfirmation = (previous: AutomationApiView, next: AutomationApiSettings, rotateToken: boolean): boolean =>
  rotateToken || next.port !== previous.port || (!previous.enabled && next.enabled) || (next.enabled && !previous.tokenConfigured)

/** Confirmation for enabling/updating/disabling the local loopback trigger interface and its bearer token. */
export const automationApiConfirmation = (input: { previous: AutomationApiView; next: AutomationApiSettings; rotateToken: boolean; protectedStorage: boolean }): TrustedConfirmationRequest => {
  const enabled = (value: boolean): string => escapedText(value ? '已启用' : '已停用')
  const port = escapedText(String(input.next.port))
  const rotate = escapedText(input.rotateToken ? '是（旧令牌立即失效）' : '否')
  const disabledRotation = !input.next.enabled && input.rotateToken
  const storage = input.protectedStorage ? '令牌加密保存，不进入备份。' : '受保护存储不可用：令牌仅存于本次会话内存，重启后失效；不进入备份。'
  const action = disabledRotation
    ? input.previous.enabled
      ? '停用'
      : '轮换令牌并保持停用'
    : input.next.enabled
      ? input.previous.enabled
        ? '更新'
        : '启用'
      : input.previous.enabled
        ? '停用'
        : '更新'
  return {
    kind: 'automation-api',
    title: disabledRotation ? (input.previous.enabled ? '停用并轮换令牌' : '轮换令牌并保持停用') : '修改本机触发接口',
    message: disabledRotation ? (input.previous.enabled ? '停用本机触发接口并轮换令牌？' : '轮换本机触发接口令牌并保持停用？') : `${action}本机触发接口？`,
    detail: [
      `状态：${enabled(input.previous.enabled)} → ${enabled(input.next.enabled)}`,
      `端口：${port}（仅 127.0.0.1）`,
      `轮换令牌：${rotate}`,
      ...(disabledRotation ? ['轮换后服务保持停用，不启动监听。'] : []),
      '权限：仅运行已启用日程（POST /v1/projects/<projectId>/schedules/<scheduleId>/run，来源 api）；不可管理配置，不授予工具或审批。',
      '仅接受 Bearer token；拒绝带 Origin 的请求；请求限流、限时。旧令牌轮换或停用后立即失效且不可恢复；新令牌仅显示一次。',
      storage,
    ].join('\n'),
    confirmLabel: disabledRotation
      ? input.previous.enabled
        ? '停用并轮换令牌'
        : '轮换令牌并保持停用'
      : input.next.enabled || !input.previous.enabled
        ? '确认本机触发接口设置'
        : '确认停用本机触发接口',
    cancelLabel: '取消',
  }
}
