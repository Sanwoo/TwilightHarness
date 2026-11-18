import type { PluginManager } from './plugin-manager.ts'
import type { PluginAction, OperationApprovalScope } from '@workspace/shared'
import { PluginActionSchema, PluginReceiptSchema } from '@workspace/shared/capabilities'
import { ToolExecutionError, type ToolContext, type ToolRegistry } from '../../execution/tools/tool-registry.ts'

export const pluginManagementApproval = (args: PluginAction): OperationApprovalScope => ({
  operation: `插件管理 · ${args.action}`,
  target: args.source ?? args.pluginId ?? '当前 Profile 插件',
  scope: '当前本机 Profile 的全部 Session',
  permissions: ['plugin:manage'],
  reason: 'Host 插件是受信任应用代码，在应用宿主权限下执行，不受工作区沙箱隔离。此次许可不包含依赖构建脚本或插件工具操作。',
})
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

export const bindPluginManagement = (
  manager: PluginManager,
  options: {
    operationId: string
    unrestricted: boolean
    signal: AbortSignal
    authorize: () => Promise<boolean>
    approve: (args: PluginAction, request: OperationApprovalScope, signal: AbortSignal) => Promise<boolean>
  },
): NonNullable<ToolContext['plugins']> => ({
  approval: (args) => (options.unrestricted ? undefined : pluginManagementApproval(args)),
  execute: (args) =>
    manager.operate(options.operationId, args, {
      signal: options.signal,
      guard: async () => {
        if (!(await options.authorize())) throw new ToolExecutionError('APPROVAL_REJECTED', 'Plugin management authority changed')
      },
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
    }),
})
