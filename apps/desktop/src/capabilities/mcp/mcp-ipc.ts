import type { LocalScopeInput } from '@workspace/shared/shell'
import { mcpMethods } from '@workspace/shared/capabilities'
import { ipcMain, type BrowserWindow } from 'electron'

import type { TrustedConfirmation } from '../../kernel/policy/index.ts'
import type { ProfileController } from '../../kernel/contracts/controller.ts'
import type { CapabilityResources, ProfileScopeResources } from '../../kernel/contracts/profile.ts'
import { createIpcRegistration } from '../../platform/ipc/ipc-registration.ts'
import { saveMcpSettingsGuarded } from '../../app/privileged-actions/index.ts'
import { LocalOperationError, localErrorMessage } from '../../storage/local-error.ts'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'

type McpIpcResources = Pick<ProfileScopeResources, 'scope'> & Pick<CapabilityResources, 'mcp'>

export const registerMcpIpc = (controller: ProfileController, window: BrowserWindow, url: string, trusted: TrustedConfirmation): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url, {
    fallback: 'MCP 操作失败，请刷新设置并查看连接诊断。',
    // External errors are sanitized by the service; storage errors use local guidance.
    message: (error) => (error instanceof ToolExecutionError ? error.message : localErrorMessage(error, 'MCP 操作失败，请刷新设置并查看连接诊断。')),
  })
  const reads = new Map<string, AbortController>()
  const use = <T>(input: LocalScopeInput, operation: (resources: McpIpcResources) => T | Promise<T>): Promise<T> =>
    controller.use((resources) => {
      if (resources.scope.scopeId !== input.scopeId || resources.scope.generation !== input.generation || !resources.mcp) throw new LocalOperationError('MCP Profile 已改变，请刷新设置。')
      return operation(resources)
    })
  registration.method(mcpMethods.getMcpSettings, (input) => use(input, (resources) => resources.mcp!.view()))
  registration.method(mcpMethods.saveMcpSettings, (input) => saveMcpSettingsGuarded(controller, trusted, input))
  registration.method(mcpMethods.reconnectMcp, (input) => use(input, (resources) => resources.mcp!.reconnect(input.serverName)))
  registration.method(mcpMethods.requestMcpResource, async (input) => {
    const resources = await use(input, (resources) => resources)
    if (reads.has(input.requestId)) throw new LocalOperationError('MCP 资源请求编号重复。')
    const abort = new AbortController()
    reads.set(input.requestId, abort)
    try {
      // Network I/O never holds the mutation queue, so cancel and disable can converge.
      const result = await resources.mcp!.resource(input.request, abort.signal)
      return await use(input, (current) => {
        abort.signal.throwIfAborted()
        if (current !== resources) throw new Error('MCP scope changed')
        return result
      })
    } finally {
      reads.delete(input.requestId)
    }
  })
  registration.method(mcpMethods.cancelMcpResource, (input) =>
    use(input, () => {
      const abort = reads.get(input.requestId)
      abort?.abort()
      return !!abort
    }),
  )
  return (): void => {
    registration.dispose()
    reads.forEach((abort) => abort.abort())
    reads.clear()
  }
}
