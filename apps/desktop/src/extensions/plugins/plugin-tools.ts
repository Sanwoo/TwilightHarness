import type { PluginManager } from './plugin-manager.ts'
import { type PluginAction, PluginActionSchema, PluginReceiptSchema, type PluginInspection, type PluginRecord } from '@workspace/shared/capabilities'
import type { OperationApprovalScope } from '@workspace/shared/tasks'
import { canonicalJson } from '@workspace/shared/common'
import { ToolExecutionError, type ToolContext, type ToolRegistry } from '../../execution/tools/tool-registry.ts'

interface PluginToolBinding {
  inspection?: Pick<PluginInspection, 'source' | 'packageName' | 'manifest' | 'contentDigest'>
  record?: PluginRecord | null
}

const pluginManagementApproval = (args: PluginAction, binding?: PluginToolBinding): OperationApprovalScope => {
  const inspected = binding?.inspection
  const record = binding?.record
  const reason = [
    'Host 插件是受信任应用代码，在应用宿主权限下执行，不受工作区沙箱隔离。此次许可不包含依赖构建脚本或插件工具操作。',
    ...(inspected
      ? [
          `目标插件：${inspected.manifest.id} · 包名：${inspected.packageName} · 版本：${inspected.manifest.version} · 宿主入口：${inspected.manifest.hostEntry}${
            inspected.contentDigest ? ` · 内容摘要：${inspected.contentDigest}` : ' · 来源包未提供内容摘要'
          }`,
        ]
      : []),
    ...(record ? [`当前已安装：${record.packageName}@${record.manifest.version}`] : []),
  ].join('；')
  return {
    operation: `插件管理 · ${args.action}`,
    target: inspected ? `${inspected.packageName}@${inspected.manifest.version}（${inspected.source}）` : (args.source ?? args.pluginId ?? '当前 Profile 插件'),
    scope: '当前本机 Profile 的全部 Session',
    permissions: ['plugin:manage'],
    reason: reason.slice(0, 2000),
  }
}
export const registerPluginManagerTool = (registry: Pick<ToolRegistry, 'register'>): (() => void) =>
  registry.register({
    name: 'plugin_manager',
    version: '1.0.0',
    parameters: PluginActionSchema,
    roles: ['main'],
    initial: false,
    description:
      'Manage this Profile’s Twilight ABI plugins. Every action requires danger-full-access or exact-call approval. Host code runs with app privileges outside the workspace sandbox. Build scripts need separate approval. Sources: absolute local directories or registry specs. Updates are explicit. Receipts report operationId, changed, application, stage, error, packageResult and pendingBuilds; failures may have disk effects. Never replay unknown effects.',
    authorize: async (_args, context) => {
      if (!context.plugins) throw new Error('Plugin manager unavailable')
    },
    approval: (args, context) => context.plugins!.approval(args as PluginAction),
    execute: (args, context) => context.plugins!.execute(args as PluginAction),
    output: { schema: PluginReceiptSchema, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
  })

interface PluginManagementOptions {
  operationId: string
  unrestricted: boolean
  signal: AbortSignal
  authorize: () => Promise<boolean>
  approve: (args: PluginAction, request: OperationApprovalScope, signal: AbortSignal) => Promise<boolean>
}

/** Inspect and resolve the plugin management binding for one operation request. */
const preparePluginToolBinding = async (manager: PluginManager, options: PluginManagementOptions, guard: () => Promise<void>, args: PluginAction): Promise<PluginToolBinding> => {
  const inspects = args.action === 'install' || args.action === 'update'
  if (inspects && !args.source) throw new Error('Installation source required')
  const inspection = inspects && args.source ? await manager.inspectSource(options.operationId, args.source, { signal: options.signal, guard }) : undefined
  const record =
    args.action === 'enable' || args.action === 'update' || args.action === 'approve-builds' ? (manager.view().plugins.find((row) => row.manifest.id === args.pluginId) ?? null) : undefined
  return {
    ...(inspection
      ? {
          inspection: {
            source: inspection.source,
            packageName: inspection.packageName,
            manifest: inspection.manifest,
            ...(inspection.contentDigest ? { contentDigest: inspection.contentDigest } : {}),
          },
        }
      : {}),
    ...(record !== undefined ? { record } : {}),
  }
}

export const bindPluginManagement = (manager: PluginManager, options: PluginManagementOptions): NonNullable<ToolContext['plugins']> => {
  let cached: { key: string; promise: Promise<PluginToolBinding> } | undefined
  const guard = async (): Promise<void> => {
    if (!(await options.authorize())) throw new ToolExecutionError('APPROVAL_REJECTED', 'Plugin management authority changed')
  }
  const prepare = (args: PluginAction): Promise<PluginToolBinding> => {
    const key = canonicalJson(args)
    if (cached?.key === key) return cached.promise
    const promise = preparePluginToolBinding(manager, options, guard, args)
    cached = { key, promise }
    return promise
  }
  return {
    approval: async (args) => (options.unrestricted ? undefined : pluginManagementApproval(args, await prepare(args))),
    execute: async (args) => {
      const binding = await prepare(args)
      return manager.operate(options.operationId, args, {
        signal: options.signal,
        guard,
        approveBuilds: (builds, signal) =>
          options.approve(
            args,
            {
              operation: '运行指定依赖安装脚本',
              target: builds.join(', '),
              scope: '仅本次插件构建',
              permissions: ['plugin:build-scripts'],
              reason: '构建脚本具有应用宿主权限；管理操作许可不能授权这些脚本。此次批准完成后清除。',
            },
            signal,
          ),
        ...(binding.record !== undefined ? { expectedRecord: binding.record } : {}),
        ...(binding.inspection ? { expectedInspection: binding.inspection } : {}),
      })
    },
  }
}
