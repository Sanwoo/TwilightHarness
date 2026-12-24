/**
 * Module: kernel/policy/execution
 * Responsibility: authority-change predicates and confirmations for execution settings, local permissions and approvals.
 * Boundary: pure functions over shared DTOs.
 */
import { canonicalJson } from '@workspace/shared/common'
import { resolvePtcSettings } from '@workspace/shared/capabilities'
import type { ApprovalPolicy, ExecutionSettings, OperationApproval, PermissionPreset } from '@workspace/shared/tasks'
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
  return [
    `权限预设：${previousPreset} → ${nextPreset}`,
    `审批策略：${previousPolicy} → ${nextPolicy}`,
    `内置浏览器：${previous.browserEnabled === true} → ${next.browserEnabled === true}`,
    ...(canonicalJson(resolvePtcSettings(previous.ptc)) !== canonicalJson(resolvePtcSettings(next.ptc))
      ? ['PTC 配置变化：', `旧：${jsonText(resolvePtcSettings(previous.ptc), 2)}`, `新：${jsonText(resolvePtcSettings(next.ptc), 2)}`]
      : []),
    '',
    '完整新设置：',
    jsonText(next, 2),
    '',
    '提升权限会影响之后启动的代理会话：danger-full-access 关闭 shell 文件沙箱，并且可能跳过需要审批的操作；never 策略会改变审批请求的默认处置；browserEnabled 启用真实浏览器工具；PTC 允许模型生成脚本调用已授权工具。',
    '只有在本机主进程安全确认窗口或系统原生对话框中由真人确认后才能应用。',
  ].join('\n')
}

const permissionLabels: Record<keyof ProjectPermissions, string> = {
  fileAccess: '文件访问',
  modelSend: '模型发送',
  browserAccess: '浏览器访问',
}

/** Newly enabled local permissions expand project authority and require a main-owned confirmation. */
export const requiresLocalPermissionsConfirmation = (previous: ProjectPermissions, next: ProjectPermissions): boolean =>
  (Object.keys(permissionLabels) as (keyof ProjectPermissions)[]).some((key) => !previous[key] && next[key])

const describeLocalPermissionsEscalation = (previous: ProjectPermissions, next: ProjectPermissions, existing?: FileAccessReenableContext): string => {
  const enabled = (Object.keys(permissionLabels) as (keyof ProjectPermissions)[]).filter((key) => !previous[key] && next[key]).map((key) => permissionLabels[key])
  const active = (Object.keys(permissionLabels) as (keyof ProjectPermissions)[]).filter((key) => next[key]).map((key) => permissionLabels[key])
  const reenablingFileAccess = !previous.fileAccess && next.fileAccess
  return [
    `本次新启用：${enabled.join('、')}`,
    `启用后的项目授权：${active.join('、') || '无'}`,
    ...(reenablingFileAccess ? existingFileAccessLines(existing) : []),
    '',
    '关闭或保持权限不需要确认；扩大授权必须由本机真人确认。',
  ].join('\n')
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
    `项目：${escapedText(context.projectName ?? '（未知名称）')}（${escapedText(context.projectId)}）`,
    `会话：${escapedText(context.conversationId)}`,
    `Session：${escapedText(context.sessionId)}`,
    ...(context.previousPolicy ? [`审批策略：${context.previousPolicy} → ${policy}`] : []),
    '',
    '审批策略属于该会话的授权配置，Renderer 不能自行修改。请核对目标项目与会话后确认。',
  ].join('\n'),
  confirmLabel: '确认修改策略',
  cancelLabel: '取消',
})

/** Confirmation listing authority-expanding execution setting changes. */
export const executionSettingsConfirmation = (previous: ExecutionSettings, next: ExecutionSettings): TrustedConfirmationRequest => ({
  kind: 'execution-settings',
  title: '提升新会话执行权限',
  message: '允许保存会提升执行权限的设置吗？',
  detail: describeExecutionSettingsEscalation(previous, next),
  confirmLabel: '确认提升权限',
  cancelLabel: '取消',
})

/** Confirmation for re-enabling project file, model or browser permissions. */
export const localPermissionsConfirmation = (
  project: { id: string; name: string },
  previous: ProjectPermissions,
  next: ProjectPermissions,
  existing?: FileAccessReenableContext,
): TrustedConfirmationRequest => ({
  kind: 'local-permissions',
  title: '扩大项目授权',
  message: `允许为项目「${escapedText(project.name)}」启用新的本机授权吗？`,
  detail: [`项目：${escapedText(project.name)}`, `项目 ID：${escapedText(project.id)}`, '', describeLocalPermissionsEscalation(previous, next, existing)].join('\n'),
  confirmLabel: '确认启用授权',
  cancelLabel: '取消',
})

/** Trusted approval must show the exact arguments and command the broker will execute; never truncate security-relevant fields. */
export const operationApprovalConfirmation = (approval: OperationApproval): TrustedConfirmationRequest => ({
  kind: 'operation-approval',
  title: '批准本次操作',
  message: escapedText(approval.request.operation),
  detail: [
    `项目：${escapedText(approval.projectId)} · 会话：${escapedText(approval.conversationId)} · 任务：${escapedText(approval.taskId)}`,
    `目标：${escapedText(approval.request.target)}`,
    `范围：${escapedText(approval.request.scope)}`,
    `所需权限：${approval.request.permissions.map(escapedText).join('、')}`,
    `原因：${escapedText(approval.request.reason)}`,
    `工具：${escapedText(approval.toolName)} · 调用：${escapedText(approval.callId)}`,
    '',
    '以下内容来自代理请求，可能受不可信内容影响；请核对目标、参数与命令后确认。',
    '参数：',
    jsonText(approval.arguments, 2),
    ...(approval.request.execution ? ['', '准确命令与沙箱策略：', jsonText(approval.request.execution, 2)] : []),
    '',
    '这是由 main 持有的可信确认；Renderer 不能代替你批准或拒绝。',
  ].join('\n'),
  confirmLabel: '允许本次',
  cancelLabel: '拒绝',
})
