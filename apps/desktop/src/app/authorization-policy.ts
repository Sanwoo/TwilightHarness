import { homedir } from 'node:os'
import {
  SkillRootsSchema,
  type ForgeAction,
  type McpServer,
  type ModelProvider,
  type ModelProviderView,
  type ModelRoute,
  type NativeSelection,
  type PluginAction,
  type PluginInspection,
  type PluginRecord,
  type WebSearchConfig,
} from '@workspace/shared/capabilities'
import { canonicalJson, parseDto } from '@workspace/shared/common'
import type { ApprovalPolicy, ExecutionSettings, OperationApproval, PermissionPreset, UserQuestionAnswer, UserQuestionItem } from '@workspace/shared/tasks'
import type { ScheduleCreate, ScheduleRecord, ScheduleUpdate } from '@workspace/shared/schedules'
import type { Static } from 'typebox'

export type TrustedConfirmationKind =
  | 'operation-approval'
  | 'execution-settings'
  | 'local-permissions'
  | 'directory-grant'
  | 'approval-policy'
  | 'native-consent'
  | 'native-os-permission'
  | 'external-link'
  | 'forge-action'
  | 'plugin-management'
  | 'plugin-builds'
  | 'plugin-settings'
  | 'mcp-settings'
  | 'real-model-task'
  | 'real-model-turn'
  | 'real-model-child'
  | 'real-model-answer'
  | 'real-model-wake'
  | 'open-source-file'
  | 'web-settings'
  | 'model-endpoint'
  | 'model-remove'
  | 'model-switch'
  | 'goal-automation'
  | 'schedule-automation'

export interface TrustedConfirmationRequest {
  kind: TrustedConfirmationKind
  title: string
  message: string
  detail: string
  confirmLabel: string
  cancelLabel?: string
}

/** Main-owned confirmation surface. Untrusted renderer content can request it, never satisfy it. */
export interface TrustedConfirmation {
  confirm: (request: TrustedConfirmationRequest, options?: { signal?: AbortSignal }) => Promise<boolean>
}

const unsafeConfirmationCode = (code: number): boolean =>
  code < 0x20 ||
  (code >= 0x7f && code <= 0x9f) ||
  code === 0x061c ||
  code === 0x200e ||
  code === 0x200f ||
  code === 0x2028 ||
  code === 0x2029 ||
  (code >= 0x202a && code <= 0x202e) ||
  (code >= 0x2066 && code <= 0x2069)

const escapeUnsafeUnicode = (value: string, allowNewline = false): string =>
  [...value]
    .map((char): string => {
      const code = char.codePointAt(0)!
      return code === 0x0a && allowNewline ? char : unsafeConfirmationCode(code) ? `\\u${code.toString(16).padStart(4, '0')}` : char
    })
    .join('')

/** Keep single-line confirmation fields from forging extra lines or bidi spoofing. */
const escapedText = (value: string): string => escapeUnsafeUnicode(value.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('\r', '\\r').replaceAll('\t', '\\t'))
const jsonText = (value: unknown, space?: number): string => escapeUnsafeUnicode(JSON.stringify(value, null, space), true)

export interface ProjectPermissions {
  fileAccess: boolean
  modelSend: boolean
  browserAccess: boolean
}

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
  if (canonicalJson(next.ptc ?? null) !== canonicalJson(previous.ptc ?? null)) return true
  return false
}

export const describeExecutionSettingsEscalation = (previous: ExecutionSettings, next: ExecutionSettings): string => {
  const previousPreset = effectivePreset(previous)
  const nextPreset = effectivePreset(next)
  const previousPolicy = effectiveApprovalPolicy(previous)
  const nextPolicy = effectiveApprovalPolicy(next)
  return [
    `权限预设：${previousPreset} → ${nextPreset}`,
    `审批策略：${previousPolicy} → ${nextPolicy}`,
    `内置浏览器：${previous.browserEnabled === true} → ${next.browserEnabled === true}`,
    ...(canonicalJson(previous.ptc ?? null) !== canonicalJson(next.ptc ?? null) ? ['PTC 配置变化：', `旧：${jsonText(previous.ptc ?? null, 2)}`, `新：${jsonText(next.ptc ?? null, 2)}`] : []),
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

export interface FileAccessReenableContext {
  activeGrants: readonly string[]
  files: readonly string[]
}

const existingFileAccessLines = (existing?: FileAccessReenableContext): string[] => [
  ...(existing?.activeGrants.length ? [`将恢复可读的已有授权目录：${existing.activeGrants.map(escapedText).join('、')}`] : []),
  ...(existing?.files.length ? [`将恢复可读的已有文件快照：${existing.files.map(escapedText).join('、')}`] : []),
]

export const describeLocalPermissionsEscalation = (previous: ProjectPermissions, next: ProjectPermissions, existing?: FileAccessReenableContext): string => {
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

export const directoryGrantConfirmation = (project: { id: string; name: string }, previous: ProjectPermissions, path: string, existing?: FileAccessReenableContext): TrustedConfirmationRequest => ({
  kind: 'directory-grant',
  title: '授权项目目录',
  message: `允许项目「${escapedText(project.name)}」访问所选目录吗？`,
  detail: [
    `项目：${escapedText(project.name)}（${escapedText(project.id)}）`,
    `目录：${escapedText(path)}`,
    ...(previous.fileAccess ? ['文件访问：保持启用'] : ['文件访问：false → true（将新启用：文件访问）', ...existingFileAccessLines(existing)]),
    '',
    '确认后，此项目会新增一条本机目录授权；代理工具可读取该目录及后续导入的文件快照，授权关闭或撤销后不可再读取。',
    '目录授权属于本机文件访问权限；Renderer 不能代替真人确认。',
  ].join('\n'),
  confirmLabel: '确认授权目录',
  cancelLabel: '取消',
})

/** Switching a session to approvalPolicy=never is an authority change, never a renderer-only setting. */
export const requiresApprovalPolicyConfirmation = (previous: ApprovalPolicy | undefined, next: ApprovalPolicy): boolean => next === 'never' && previous !== 'never'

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

export const executionSettingsConfirmation = (previous: ExecutionSettings, next: ExecutionSettings): TrustedConfirmationRequest => ({
  kind: 'execution-settings',
  title: '提升新会话执行权限',
  message: '允许保存会提升执行权限的设置吗？',
  detail: describeExecutionSettingsEscalation(previous, next),
  confirmLabel: '确认提升权限',
  cancelLabel: '取消',
})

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

export const nativeConsentConfirmation = (selection: Pick<NativeSelection, 'identity' | 'bundleId' | 'pid'>): TrustedConfirmationRequest => ({
  kind: 'native-consent',
  title: '允许应用持久访问',
  message: `始终允许 Twilight Harness 访问「${escapedText(selection.identity.name)}」吗？`,
  detail: [
    `应用：${escapedText(selection.identity.name)}`,
    `Bundle ID：${escapedText(selection.bundleId ?? '（无）')}`,
    `可执行路径：${escapedText(selection.identity.executablePath ?? '（无）')}`,
    `PID：${selection.pid ?? '（未运行）'}`,
    `身份指纹：${escapedText(selection.identity.id)}`,
    '',
    '允许后，本机此 Profile 可以启动、观察、截图和控制该应用。此身份不认证发布者；系统辅助功能与屏幕录制权限需另行授予。',
  ].join('\n'),
  confirmLabel: '始终允许',
  cancelLabel: '拒绝',
})

export const nativeOsPermissionConfirmation = (permission: 'accessibility' | 'screenRecording', action: 'request' | 'settings'): TrustedConfirmationRequest => ({
  kind: 'native-os-permission',
  title: '请求系统原生权限',
  message: action === 'request' ? '允许向 macOS 请求系统权限吗？' : '允许打开 macOS 隐私与安全性设置吗？',
  detail: `权限：${permission === 'accessibility' ? '辅助功能' : '屏幕录制'}\n操作：${action === 'request' ? '触发系统原生权限请求' : '打开系统设置页面'}\n\n系统权限允许后可在本机读取窗口或屏幕内容；请确认这是你的真实操作。`,
  confirmLabel: action === 'request' ? '确认请求系统权限' : '确认打开设置',
  cancelLabel: '取消',
})

export const externalLinkConfirmation = (url: string): TrustedConfirmationRequest => ({
  kind: 'external-link',
  title: '打开外部链接',
  message: '允许在系统默认浏览器中打开此链接吗？',
  detail: `${escapedText(url)}\n\n外部链接会离开 Twilight Harness 并交由系统浏览器处理；请确认域名与参数是你预期的真实操作。`,
  confirmLabel: '打开链接',
  cancelLabel: '取消',
})

export const forgeActionConfirmation = (input: Pick<ForgeAction, 'action' | 'bindingId' | 'headSha' | 'requestId' | 'method'>, referenceUrl?: string): TrustedConfirmationRequest => ({
  kind: 'forge-action',
  title: input.action === 'merge' ? '合并远端 Pull Request' : '标记远端 Pull Request 为 Ready',
  message: input.action === 'merge' ? '允许合并远端 GitHub PR 吗？' : '允许将远端 GitHub PR 标记为 Ready 吗？',
  detail: [
    ...(referenceUrl ? [`PR：${escapedText(referenceUrl)}`] : []),
    `动作：${input.action}${input.method ? `（${escapedText(input.method)}）` : ''}`,
    `Head SHA：${escapedText(input.headSha)}`,
    `绑定：${escapedText(input.bindingId)} · 操作：${escapedText(input.requestId)}`,
    '',
    '此操作会直接修改远端 GitHub 仓库，可能不可逆；Renderer 请求本身不构成授权，必须由真人确认。',
    '请核对 PR、提交 SHA 与合并方式后由真人确认。',
  ].join('\n'),
  confirmLabel: input.action === 'merge' ? '确认合并 PR' : '确认标记 Ready',
  cancelLabel: '取消',
})

export const requiresPluginActionConfirmation = (action: PluginAction['action']): boolean => action === 'install' || action === 'update' || action === 'enable'

export const pluginActionConfirmation = (
  request: Pick<PluginAction, 'action' | 'source' | 'pluginId'>,
  record?: Pick<PluginRecord, 'packageName' | 'source' | 'manifest'>,
  inspection?: Pick<PluginInspection, 'source' | 'packageName' | 'manifest' | 'contentDigest'>,
): TrustedConfirmationRequest => {
  // Install/update identities come from the inspected package; enable identities come from the stored record.
  const verifiedRecord = request.action === 'install' ? undefined : record
  const inspected = request.action === 'install' || request.action === 'update' ? inspection : undefined
  const source = inspected?.source ?? (request.action === 'install' || request.action === 'update' ? (request.source ?? verifiedRecord?.source) : verifiedRecord?.source)
  const pluginId = inspected?.manifest.id ?? verifiedRecord?.manifest.id ?? (request.action === 'install' ? '（安装后由包清单确定，不采信请求中的 pluginId）' : '（未知或未安装）')
  const actionLabel = request.action === 'update' ? '更新并激活' : request.action === 'install' ? '安装并激活' : '启用'
  return {
    kind: 'plugin-management',
    title: request.action === 'install' ? '安装并激活插件' : request.action === 'update' ? '更新并激活插件' : '启用插件',
    message: `允许${actionLabel}此插件吗？`,
    detail: [
      `动作：${request.action}`,
      `插件 ID：${escapedText(pluginId)}`,
      `${request.action === 'update' ? '目标来源' : '来源'}：${escapedText(source ?? '（未知）')}`,
      ...(inspected
        ? [
            `目标包名：${escapedText(inspected.packageName)}`,
            `目标版本：${escapedText(inspected.manifest.version)}`,
            `目标宿主入口：${escapedText(inspected.manifest.hostEntry)}`,
            ...(inspected.contentDigest ? [`目标内容摘要（SHA-256）：${escapedText(inspected.contentDigest)}`] : []),
          ]
        : []),
      ...(request.action === 'update' && verifiedRecord ? [`当前来源：${escapedText(verifiedRecord.source)}`] : []),
      ...(verifiedRecord
        ? [`当前已安装版本：${escapedText(verifiedRecord.manifest.version)}`, `包名：${escapedText(verifiedRecord.packageName)}`, `当前宿主入口：${escapedText(verifiedRecord.manifest.hostEntry)}`]
        : []),
      ...(request.action === 'update'
        ? [
            inspected?.contentDigest
              ? '更新包的实际版本、宿主入口与内容摘要将按来源包核验；身份、包名或内容不一致会拒绝。'
              : '更新包的实际版本与宿主入口将按来源包核验；身份或包名不一致会拒绝；来源包未提供内容摘要，不校验包文件字节。',
          ]
        : []),
      ...(inspected?.contentDigest ? ['本地包内容摘要绑定确认时的全部包文件；确认后文件被修改或替换会拒绝安装。'] : []),
      '',
      '插件宿主代码会以应用宿主权限在 main 进程执行，不受工作区沙箱隔离，可访问本机文件、网络与宿主服务。',
      '仅在你信任该来源与代码时确认安装/启用。',
    ].join('\n'),
    confirmLabel: request.action === 'enable' ? '确认启用插件' : request.action === 'update' ? '确认更新插件' : '确认安装插件',
    cancelLabel: '取消',
  }
}

export const pluginBuildConfirmation = (builds: readonly string[], plugin?: { pluginId: string; packageName: string; version: string; source: string }): TrustedConfirmationRequest => ({
  kind: 'plugin-builds',
  title: '批准插件安装脚本',
  message: '仅本次运行以下依赖的安装脚本吗？',
  detail: [
    ...(plugin ? [`插件：${escapedText(plugin.pluginId)}`, `包名：${escapedText(plugin.packageName)}`, `版本：${escapedText(plugin.version)}`, `来源：${escapedText(plugin.source)}`, ''] : []),
    ...builds.map((build) => `- ${jsonText(build)}`),
    '',
    '脚本具有应用宿主权限，不受工作区沙箱隔离。',
  ].join('\n'),
  confirmLabel: '仅本次运行',
  cancelLabel: '取消',
})

const mcpBindingDisplay = (binding: { value: string } | { secretRef: string }): string => ('secretRef' in binding ? `<secretRef:${binding.secretRef}>` : binding.value)
const mcpResolvedDisplay = (binding: { value: string } | { secretRef: string }, resolved: Readonly<Record<string, string | null>>): string => {
  if (!('secretRef' in binding)) return binding.value
  const value = Object.hasOwn(resolved, binding.secretRef) ? resolved[binding.secretRef] : undefined
  return value === undefined ? `<secretRef:${binding.secretRef}>` : `<secretRef:${binding.secretRef}>=${value === null ? '（已清除）' : value}`
}
const mcpEntriesJson = (entries: [string, string][]): string => jsonText(Object.fromEntries(entries))

const mcpServerKey = (server: McpServer): string => canonicalJson(JSON.parse(JSON.stringify(server)) as unknown)

/** MCP stdio servers spawn processes with app-host privileges; enabling or changing an enabled server and any secret write are privileged. */
export const requiresMcpSettingsConfirmation = (previous: readonly McpServer[], next: readonly McpServer[], secrets: Readonly<Record<string, string | null>> = {}): boolean => {
  const before = new Map(previous.map((server) => [server.serverName, mcpServerKey(server)]))
  if (next.some((server) => server.enabled && before.get(server.serverName) !== mcpServerKey(server))) return true
  // Any secret write or clear is privileged even while no server is enabled: a later enable/change must not activate an unseen value.
  if (Object.keys(secrets).length) return true
  return false
}

export const mcpSettingsConfirmation = (
  next: readonly McpServer[],
  changedSecrets: readonly string[] = [],
  resolvedSecrets: Readonly<Record<string, string | null>> = {},
): TrustedConfirmationRequest => ({
  kind: 'mcp-settings',
  title: '保存并连接 MCP 服务器',
  message: '允许保存会启用 MCP 服务器、修改已启用服务器配置或更新密钥绑定的设置吗？',
  detail: [
    ...next
      .filter((server) => server.enabled)
      .map((server) => {
        if (server.transport === 'stdio') {
          const env = Object.entries(server.env)
          return [
            `- 服务器：${jsonText(server.serverName)}（stdio）`,
            `  argv（JSON）：${jsonText([server.command, ...server.args])}`,
            ...(server.cwd ? [`  cwd：${jsonText(server.cwd)}`] : [`  cwd：${jsonText(homedir())}（默认用户主目录）`]),
            ...(env.length ? [`  env 绑定（JSON）：${mcpEntriesJson(env.map(([key, binding]) => [key, mcpBindingDisplay(binding)]))}`] : []),
            ...(env.length ? [`  实际注入 env（JSON）：${mcpEntriesJson(env.map(([key, binding]) => [key, mcpResolvedDisplay(binding, resolvedSecrets)]))}`] : []),
          ].join('\n')
        }
        const headers = Object.entries(server.headers)
        return [
          `- 服务器：${jsonText(server.serverName)}（${server.transport}）`,
          `  URL：${jsonText(server.url)}`,
          ...(headers.length ? [`  headers 绑定（JSON）：${mcpEntriesJson(headers.map(([key, binding]) => [key, mcpBindingDisplay(binding)]))}`] : []),
          ...(headers.length ? [`  实际注入 headers（JSON）：${mcpEntriesJson(headers.map(([key, binding]) => [key, mcpResolvedDisplay(binding, resolvedSecrets)]))}`] : []),
        ].join('\n')
      }),
    ...(changedSecrets.length ? ['', `本次更新的密钥引用：${changedSecrets.map(escapedText).join('、')}`] : []),
    '',
    'MCP 服务器进程以应用宿主权限运行，不受工作区沙箱隔离；stdio 配置可启动任意本机命令并读取 env，HTTP 配置可连接远端服务并发送 headers 与会话上下文。',
    '请核对完整命令、参数、URL、env 与 headers 的实际注入值后由真人确认。',
  ].join('\n'),
  confirmLabel: '确认保存并连接',
  cancelLabel: '取消',
})

/** Built-in settings expose read envelopes ({revision,value} or {revision,roots}); unwrap the previous value defensively. */
const builtinSettingPrevious = (input: { pluginId: string; id: string }, previous: unknown): unknown => {
  if (!previous || typeof previous !== 'object' || Array.isArray(previous)) return previous
  const key = input.pluginId === 'general' && input.id === 'skills' ? 'roots' : 'value'
  return key in previous ? (previous as Record<string, unknown>)[key] : previous
}

/** Built-in plugin settings can expand host/agent capabilities; sensitive changes require main confirmation. */
export const builtinPluginSettingChange = (input: { pluginId: string; id: string }, previous: unknown, next: unknown): TrustedConfirmationRequest | null => {
  if (input.pluginId !== 'general') return null
  const previousValue = builtinSettingPrevious(input, previous)
  if (input.id === 'browser') {
    if (next !== true || previousValue === true) return null
    return {
      kind: 'plugin-settings',
      title: '启用内置浏览器能力',
      message: '允许启用内置浏览器工具吗？',
      detail: '启用后，已获得项目和文件授权的会话可驱动真实浏览器访问网站，并读取页面内容、截图和下载。请确认这是你的真实操作。',
      confirmLabel: '确认启用浏览器',
      cancelLabel: '取消',
    }
  }
  if (input.id === 'ptc') {
    if (canonicalJson(previousValue) === canonicalJson(next)) return null
    return {
      kind: 'plugin-settings',
      title: '修改 PTC 脚本工具设置',
      message: '允许修改 PTC 设置吗？',
      detail: `将修改 PTC 脚本工具配置：\n${jsonText(next, 2)}\n\nPTC 允许模型生成并运行脚本调用已授权工具；请核对配置变化后确认。`,
      confirmLabel: '确认修改 PTC',
      cancelLabel: '取消',
    }
  }
  if (input.id === 'skills') {
    let nextRoots: Static<typeof SkillRootsSchema>
    let previousRoots: Static<typeof SkillRootsSchema>
    try {
      nextRoots = parseDto(SkillRootsSchema, next)
    } catch {
      return null
    }
    try {
      previousRoots = parseDto(SkillRootsSchema, previousValue)
    } catch {
      previousRoots = []
    }
    /** Only enabled path/scope/project authority counts; disabling or removing roots lowers access. */
    const authorityKey = (root: Static<typeof SkillRootsSchema>[number]): string => canonicalJson([root.path, root.scope, root.scope === 'workspace' ? (root.projectId ?? null) : null])
    const known = new Set(previousRoots.filter((root) => root.enabled).map(authorityKey))
    const added = nextRoots.filter((root) => root.enabled && !known.has(authorityKey(root)))
    if (!added.length) return null
    return {
      kind: 'plugin-settings',
      title: '添加技能根目录',
      message: '允许添加新的技能根目录吗？',
      detail: [
        ...added.map((root) => `- ${escapedText(root.scope)}${root.scope === 'workspace' && root.projectId ? `（项目 ${escapedText(root.projectId)}）` : ''}：${escapedText(root.path)}`),
        '',
        '新增根目录由 Host 直接读取本地文件并暴露给模型/用户；请核对完整绝对路径与作用域后确认。',
      ].join('\n'),
      confirmLabel: '确认添加根目录',
      cancelLabel: '取消',
    }
  }
  return null
}

export const requiresWebSettingsConfirmation = (previous: WebSearchConfig, next: WebSearchConfig, hasKeyChange: boolean): boolean => hasKeyChange || canonicalJson(previous) !== canonicalJson(next)

export type WebCredentialAction = 'keep' | 'replace' | 'clear' | 'clear-on-binding-change'

export const webSettingsConfirmation = (previous: WebSearchConfig, next: WebSearchConfig, keyAction: WebCredentialAction): TrustedConfirmationRequest => {
  const endpointChanged = previous.baseURL !== next.baseURL || previous.credentialRef !== next.credentialRef || previous.model !== next.model
  const configChanged = canonicalJson(previous) !== canonicalJson(next)
  const credentialOnly = !endpointChanged && !configChanged && keyAction !== 'keep'
  const clearingCredential = keyAction === 'clear'
  return {
    kind: 'web-settings',
    title: endpointChanged ? '修改网页搜索服务端点' : credentialOnly ? (clearingCredential ? '清除网页搜索 API Key' : '替换网页搜索 API Key') : '修改网页搜索限额',
    message: endpointChanged ? '允许修改网页检索设置吗？' : credentialOnly ? (clearingCredential ? '允许清除网页搜索 API Key 吗？' : '允许替换网页搜索 API Key 吗？') : '允许修改网页检索限额吗？',
    detail: [
      `Base URL：${escapedText(previous.baseURL)} → ${escapedText(next.baseURL)}`,
      `凭据引用：${escapedText(previous.credentialRef)} → ${escapedText(next.credentialRef)}`,
      `模型：${escapedText(previous.model)} → ${escapedText(next.model)}`,
      `最大输出 Token：${previous.maxTokens} → ${next.maxTokens}`,
      `单次最多搜索次数：${previous.maxUses} → ${next.maxUses}`,
      `凭据变更：${
        keyAction === 'keep' ? '保持' : keyAction === 'replace' ? '替换为新 Key' : keyAction === 'clear' ? '清除（需重新填写 Key）' : '端点或凭据引用变化，旧 Key 将被清除，需要重新填写 Key'
      }`,
      '',
      ...(endpointChanged
        ? ['保存后 web_search 工具会把模型生成的对话派生查询发送到新的 Base URL；请核对端点、模型与凭据绑定。']
        : credentialOnly
          ? [clearingCredential ? '保存后现有 Key 将被清除，需重新填写 Key；模型端点与限额保持不变。' : '保存后 web_search 工具会使用新的 Key 调用模型与搜索；模型端点与限额保持不变。']
          : ['保存后 web_search 工具会按新的额度限制调用模型与搜索，请核对限额变化。']),
      `完整新配置：${jsonText(next, 2)}`,
    ].join('\n'),
    confirmLabel: '确认修改网页检索',
    cancelLabel: '取消',
  }
}

export interface ModelSummaryRoute {
  provider: string
  model: string
  baseURL?: string
  api?: string
}

export const modelSummaryRoute = (providers: readonly Pick<ModelProvider, 'id' | 'baseURL' | 'api'>[], target: { provider: string; model: string }): ModelSummaryRoute => {
  const provider = providers.find((row) => row.id === target.provider)
  return { provider: target.provider, model: target.model, ...(provider ? { baseURL: provider.baseURL, api: provider.api } : {}) }
}

const providerModelCompaction = (providers: readonly ModelProviderView[], providerId: string, modelId: string): ModelRoute['compaction'] => {
  const provider = providers.find((row) => row.id === providerId)
  return provider?.catalog.models.find((model) => model.id === modelId)?.compaction ?? provider?.models.find((model) => model.id === modelId)?.compaction
}

export const modelSummary = (providers: readonly ModelProviderView[], model: { provider: string; id: string; compaction?: ModelRoute['compaction'] }): ModelSummaryRoute => {
  const compaction = model.compaction ?? providerModelCompaction(providers, model.provider, model.id)
  return modelSummaryRoute(providers, compaction?.summaryTarget ?? { provider: model.provider, model: model.id })
}

export const modelRouteState = (
  providers: readonly ModelProviderView[],
  model: { provider: string; id: string; baseURL: string; api: string; compaction?: ModelRoute['compaction'] },
): { provider: string; model: string; baseURL: string; api: string; summary: ModelSummaryRoute } => ({
  provider: model.provider,
  model: model.id,
  baseURL: model.baseURL,
  api: model.api,
  summary: modelSummary(providers, model),
})

export type ModelRouteState = ReturnType<typeof modelRouteState>

export interface SummaryRouteReference {
  provider: string
  model: string
  targetModel: string
}

const modelSummaryRouteText = (route: ModelSummaryRoute): string =>
  `${escapedText(route.provider)}/${escapedText(route.model)} · ${escapedText(route.baseURL ?? '（未配置端点）')}（${escapedText(route.api ?? '未知协议')}）`

const realModelRouteDetailLines = (input: { model?: string; baseURL?: string; summary?: ModelSummaryRoute }): string[] => [
  `模型：${escapedText(input.model ?? '已配置的默认模型')}`,
  `模型端点：${escapedText(input.baseURL ?? '由当前模型配置解析')}`,
  ...(input.summary ? [`摘要模型端点：${modelSummaryRouteText(input.summary)}`] : []),
]

type ModelDefinition = ModelProvider['models'][number]

const providerSummaryTargets = (models: readonly ModelDefinition[]): string =>
  canonicalJson(models.flatMap((model) => (model.compaction?.summaryTarget ? [[model.id, model.compaction.summaryTarget.provider, model.compaction.summaryTarget.model]] : [])))

const providerSummaryLines = (models: readonly ModelDefinition[], providers: readonly Pick<ModelProvider, 'id' | 'baseURL' | 'api'>[]): string[] =>
  models.flatMap((model) => {
    const target = model.compaction?.summaryTarget
    return target ? [`- ${escapedText(model.id)} → ${modelSummaryRouteText(modelSummaryRoute(providers, target))}`] : []
  })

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

export const requiresModelProviderConfirmation = (previous: ModelProviderView | undefined, next: Pick<ModelProvider, 'baseURL' | 'api' | 'models'>, replacesKey = false): boolean =>
  !previous || previous.baseURL !== next.baseURL || previous.api !== next.api || providerSummaryTargets(previous.models) !== providerSummaryTargets(next.models) || replacesKey

export const modelProviderConfirmation = (
  previous: Pick<ModelProviderView, 'id' | 'name' | 'baseURL' | 'api' | 'hasKey' | 'models'> | undefined,
  next: Pick<ModelProvider, 'id' | 'name' | 'baseURL' | 'api' | 'models'>,
  replacesKey: boolean,
  references = 0,
  summaryProviders: readonly Pick<ModelProvider, 'id' | 'baseURL' | 'api'>[] = [],
  previousSummaryProviders: readonly Pick<ModelProvider, 'id' | 'baseURL' | 'api'>[] = summaryProviders,
  summaryReferences: readonly SummaryRouteReference[] = [],
): TrustedConfirmationRequest => {
  const previousSummaries = providerSummaryLines(previous?.models ?? [], previousSummaryProviders)
  const nextSummaries = providerSummaryLines(next.models, summaryProviders)
  const endpointChanged = !previous || previous.baseURL !== next.baseURL || previous.api !== next.api || providerSummaryTargets(previous.models) !== providerSummaryTargets(next.models)
  const credentialOnly = !!previous && !endpointChanged && replacesKey
  return {
    kind: 'model-endpoint',
    title: !previous ? '添加模型服务接口' : credentialOnly ? '修改模型接口凭据' : '修改模型服务端点',
    message: !previous
      ? `允许添加模型接口「${escapedText(next.name)}」吗？`
      : credentialOnly
        ? `允许更新模型接口「${escapedText(next.name)}」的本机凭据吗？`
        : `允许修改模型接口「${escapedText(next.name)}」的端点、协议或摘要模型路由吗？`,
    detail: [
      `接口：${escapedText(next.name)}（${escapedText(next.id)}）`,
      ...(previous
        ? [`Base URL：${escapedText(previous.baseURL)} → ${escapedText(next.baseURL)}`, `API：${escapedText(previous.api)} → ${escapedText(next.api)}`]
        : [`Base URL：${escapedText(next.baseURL)}`, `API：${escapedText(next.api)}`]),
      ...(previousSummaries.length || nextSummaries.length
        ? [
            '',
            '摘要模型路由（上下文压缩摘要请求会发送到这些端点）：',
            ...(previous
              ? ['旧：', ...(previousSummaries.length ? previousSummaries : ['- 无自定义摘要路由']), '新：', ...(nextSummaries.length ? nextSummaries : ['- 无自定义摘要路由'])]
              : nextSummaries),
          ]
        : []),
      ...(previous?.hasKey && !replacesKey
        ? ['现有本机 Key 会被保留，并可能在后续模型请求/目录读取中发送到新的 Base URL。']
        : replacesKey
          ? [previous?.hasKey ? '保存时会替换该接口已保存的本机凭据绑定。' : '保存时会为该接口写入本机凭据绑定。']
          : previous
            ? ['该接口当前没有保存本机 Key；本次不会新增凭据。']
            : ['保存时不会自动新增本机 Key；请另行配置凭据。']),
      ...(references > 0 ? [`警告：该 Provider ID 当前被 ${references} 个已有任务或默认模型选择引用；保存或重新添加后，这些引用会解析到上述新端点。`] : []),
      ...(summaryReferences.length
        ? [
            `警告：该 Provider ID 当前是 ${summaryReferences.length} 个模型摘要路由的目标；保存后这些摘要请求会解析到上述新端点：`,
            ...summaryReferences.map((reference) => `- ${escapedText(reference.provider)}/${escapedText(reference.model)} 的摘要目标 ${escapedText(reference.targetModel)}`),
          ]
        : []),
      '',
      '端点、摘要模型路由或凭据变化可能把提示词、上下文或本机 Key 发送到其他服务；删除后重新添加同名 ID 也属于端点变更。请核对完整 URL、协议与摘要路由。',
    ].join('\n'),
    confirmLabel: !previous ? '确认添加接口' : credentialOnly ? '确认更新凭据' : '确认修改端点',
    cancelLabel: '取消',
  }
}

export const modelRemoveConfirmation = (
  provider: Pick<ModelProviderView, 'id' | 'name' | 'baseURL' | 'api'>,
  references: number,
  summaryReferences: readonly SummaryRouteReference[] = [],
): TrustedConfirmationRequest => ({
  kind: 'model-remove',
  title: '删除模型服务接口',
  message: `允许删除模型接口「${escapedText(provider.name)}」吗？`,
  detail: [
    `接口：${escapedText(provider.name)}（${escapedText(provider.id)}）`,
    `Base URL：${escapedText(provider.baseURL)}（${escapedText(provider.api)}）`,
    ...(references > 0 ? [`警告：该 Provider ID 被 ${references} 个已有任务或默认模型选择引用；删除后这些任务将无法请求模型，直到重新添加同名 ID（重新添加会再次要求可信确认）。`] : []),
    ...(summaryReferences.length
      ? [
          `警告：该 Provider ID 是 ${summaryReferences.length} 个模型摘要路由的目标；删除后这些摘要请求将失败，直到重新添加同名 ID：`,
          ...summaryReferences.map((reference) => `- ${escapedText(reference.provider)}/${escapedText(reference.model)} 的摘要目标 ${escapedText(reference.targetModel)}`),
        ]
      : []),
    '',
    '删除会移除本机保存的模型接口元数据和凭据绑定。',
  ].join('\n'),
  confirmLabel: '确认删除接口',
  cancelLabel: '取消',
})

export const requiresModelSwitchConfirmation = (
  previous: { provider: string; baseURL?: string; api?: string; summary?: ModelSummaryRoute } | undefined,
  next: { provider: string; baseURL?: string; api?: string; summary?: ModelSummaryRoute },
): boolean =>
  !previous || previous.provider !== next.provider || previous.baseURL !== next.baseURL || previous.api !== next.api || canonicalJson(previous.summary ?? null) !== canonicalJson(next.summary ?? null)

export const modelSwitchConfirmation = (input: {
  project: { id: string; name: string }
  taskId: string
  conversationId: string
  previous?: { provider: string; model: string; baseURL?: string; api?: string; summary?: ModelSummaryRoute }
  next: { provider: string; model: string; baseURL?: string; api?: string; summary?: ModelSummaryRoute }
}): TrustedConfirmationRequest => ({
  kind: 'model-switch',
  title: '切换会话模型端点',
  message: '允许把指定会话切换到其他模型服务端点吗？',
  detail: [
    `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
    `任务：${escapedText(input.taskId)} · 会话：${escapedText(input.conversationId)}`,
    `原模型：${input.previous ? `${escapedText(input.previous.provider)}/${escapedText(input.previous.model)} · ${escapedText(input.previous.baseURL ?? '（未知端点）')}（${escapedText(input.previous.api ?? '未知协议')}）` : '（未记录模型）'}`,
    ...(input.previous?.summary ? [`原摘要模型：${modelSummaryRouteText(input.previous.summary)}`] : []),
    `新模型：${escapedText(input.next.provider)}/${escapedText(input.next.model)} · ${escapedText(input.next.baseURL ?? '（未知端点）')}（${escapedText(input.next.api ?? '未知协议')}）`,
    ...(input.next.summary ? [`新摘要模型：${modelSummaryRouteText(input.next.summary)}`] : []),
    '',
    '切换端点后，此会话后续的提示词、工具结果与上下文会发送到新的服务；上下文压缩摘要会发送到上述摘要模型端点；请核对项目、会话与端点的真实意图。',
  ].join('\n'),
  confirmLabel: '确认切换模型端点',
  cancelLabel: '取消',
})

export const openSourceFileConfirmation = (path: string, version: string): TrustedConfirmationRequest => ({
  kind: 'open-source-file',
  title: '用系统应用打开本地文件',
  message: '允许将此本地文件交给系统默认应用打开吗？',
  detail: [
    `完整路径：${escapedText(path)}`,
    `文件版本：${escapedText(version)}`,
    '',
    '系统默认应用可能执行脚本（如 .command / .bat / .cmd）或渲染活动内容（如 .html）；本次确认绑定上述路径与该文件版本，确认期间文件被修改或替换时会拒绝打开。',
  ].join('\n'),
  confirmLabel: '用系统应用打开',
  cancelLabel: '取消',
})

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
