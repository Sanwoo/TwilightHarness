/**
 * Module: kernel/policy/execution
 * Responsibility: authority-change predicates and confirmations for execution settings, local permissions and approvals.
 * Boundary: pure functions over shared DTOs.
 */
import { canonicalJson } from '@workspace/shared/common'
import { resolvePtcSettings } from '@workspace/shared/capabilities'
import type { ApprovalPolicy, ExecutionSettings, OperationApproval, PermissionPreset } from '@workspace/shared/tasks'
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

/** Enabling, changing the listen port, rotating the token or restoring a missing token require native confirmation. */
export const requiresAutomationApiConfirmation = (previous: AutomationApiView, next: AutomationApiSettings, rotateToken: boolean): boolean =>
  rotateToken || next.port !== previous.port || (!previous.enabled && next.enabled) || (next.enabled && !previous.tokenConfigured) || (!previous.manageSchedules && next.manageSchedules)

/** Confirmation for enabling/updating/disabling the local loopback automation HTTP API and its bearer token. */
export const automationApiConfirmation = (input: { previous: AutomationApiView; next: AutomationApiSettings; rotateToken: boolean; protectedStorage: boolean }): TrustedConfirmationRequest => {
  const enabled = (value: boolean): string => escapedText(value ? '已启用' : '已停用')
  const port = escapedText(String(input.next.port))
  const rotate = escapedText(input.rotateToken ? '是（旧令牌立即失效）' : '否')
  const disabledRotation = !input.next.enabled && input.rotateToken
  const storage = input.protectedStorage
    ? '系统受保护存储可用：令牌加密后写入当前本机 Profile，明文令牌不落盘。'
    : '系统受保护存储不可用：令牌仅保留在当前 Profile 生命周期内存中，明文绝不落盘；重启后无可用令牌，服务不会自动启动，需要重新启用或轮换保存。'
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
    title: disabledRotation ? (input.previous.enabled ? '停用并轮换令牌' : '轮换令牌并保持停用') : '修改本地自动化 HTTP API',
    message: disabledRotation ? (input.previous.enabled ? '允许停用本地自动化 HTTP API 并轮换令牌吗？' : '允许轮换本地自动化 HTTP API 令牌并保持停用吗？') : `允许${action}本地自动化 HTTP API 吗？`,
    detail: [
      `启用状态：${enabled(input.previous.enabled)} → ${enabled(input.next.enabled)}`,
      `监听端口：${port}（仅绑定 IPv4 回环 127.0.0.1，不监听 0.0.0.0 或 ::）`,
      `日程管理能力：${enabled(input.previous.manageSchedules)} → ${enabled(input.next.manageSchedules)}`,
      '认证：所有请求必须携带 Authorization: Bearer token；缺少、错误或旧令牌一律拒绝。',
      ...(input.next.manageSchedules
        ? [
            '能力边界：允许立即运行已启用日程，并允许通过 API 列出、创建、修改、暂停、恢复或删除仅已有会话/新建会话目标的提示词日程；固定命令/脚本日程、多项目组、事件触发器、项目配置与其他配置仍不可通过 API 管理，也不能触发事件触发器。',
            '日程管理开关关闭后立即撤销管理能力：后续管理请求一律拒绝，仅保留既有立即运行能力；关闭操作本身不需要额外确认。',
          ]
        : ['能力边界：仅允许立即运行已启用的日程（POST /v1/projects/<projectId>/schedules/<scheduleId>/run，来源标记为 api）；不能创建、修改或删除日程、事件触发器或其他配置，也不能触发事件触发器。']),
      `轮换令牌：${rotate}`,
      ...(disabledRotation ? [`轮换后服务状态：${input.previous.enabled ? '停用' : '保持停用'}，不启动监听；旧令牌立即失效且不可恢复，新令牌仅在本次成功响应中一次性显示。`] : []),
      '轮换或禁用后旧令牌立即失效且不可恢复；首次启用生成令牌或轮换令牌时，明文 token 仅在本次成功响应的设置页中一次性显示，请立即复制保存，之后只显示末四位掩码提示。',
      storage,
      '安全边界：HTTP 服务仅监听本机回环地址，拒绝带 Origin 头的浏览器请求，不提供 CORS 头；请求体、频率与超时均有限制。自动化 API 配置、令牌提示与密文不进入本地备份，新 Profile 或恢复后默认停用且无令牌；重新打开已有受保护 Profile 保留配置与密文。',
      'Renderer 不能代替真人确认；此操作可在本机设置页随时停用。',
    ].join('\n'),
    confirmLabel: disabledRotation ? (input.previous.enabled ? '停用并轮换令牌' : '轮换令牌并保持停用') : input.next.enabled || !input.previous.enabled ? '确认自动化 API 设置' : '确认停用自动化 API',
    cancelLabel: '取消',
  }
}
