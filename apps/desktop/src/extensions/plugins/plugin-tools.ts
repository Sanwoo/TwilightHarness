import type { PluginManager } from './plugin-manager.ts'
import { pluginExecutionSummary } from '../../kernel/policy/plugins.ts'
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
    '外部插件只提供 Skills、MCP servers、Hooks 与元数据，不会在 main 或 Renderer 内执行插件 JavaScript。MCP stdio server 与 command hook 等外部进程仍以当前用户权限运行，不受工作区沙箱隔离；Hooks 需显式审核信任后才执行。',
    ...(inspected
      ? [
          `目标插件：${inspected.manifest.name ?? inspected.manifest.id} · 包名：${inspected.packageName} · 版本：${inspected.manifest.version} · 格式：${inspected.manifest.format}${
            inspected.contentDigest ? ` · 内容摘要：${inspected.contentDigest}` : ' · 来源包未提供内容摘要'
          }`,
          ...pluginExecutionSummary(inspected.manifest),
        ]
      : []),
    ...(record ? [`当前已安装：${record.packageName}@${record.manifest.version}`, `当前格式：${record.manifest.format}`, ...pluginExecutionSummary(record.manifest)] : []),
    ...(args.action === 'remove' ? [args.removeData === true ? '将删除插件的缓存与 PLUGIN_DATA 数据目录。' : '将删除插件的缓存；PLUGIN_DATA 数据目录默认保留。'] : []),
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
      'Manage this Profile’s Agent Plugins/Codex packages. Every action requires danger-full-access or exact-call approval. Plugins contribute skills, MCP servers and reviewed Hooks; no plugin JavaScript runs in the host process. Hook trust runs external commands with user privileges. Sources are absolute local package directories or marketplace:<absolute-root>#<plugin> selectors. Updates are explicit. Receipts report operationId, changed, application, stage and error; failures may have disk effects. Never replay unknown effects.',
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
  const tracked =
    args.action === 'enable' ||
    args.action === 'update' ||
    args.action === 'remove' ||
    args.action === 'disable' ||
    args.action === 'trust-hooks' ||
    args.action === 'revoke-hooks' ||
    args.action === 'clear-retained-credentials'
  const record = tracked
    ? (() => {
        if (!args.pluginId) return null
        return manager.view().plugins.find((row) => row.id === args.pluginId) ?? null
      })()
    : undefined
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
        ...(binding.record !== undefined ? { expectedRecord: binding.record } : {}),
        ...(binding.inspection ? { expectedInspection: binding.inspection } : {}),
      })
    },
  }
}
