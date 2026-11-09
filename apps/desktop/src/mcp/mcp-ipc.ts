import { mcpMethodChannels, mcpMethodInputs, type LocalScopeInput } from '@workspace/shared'
import { ipcMain, type BrowserWindow } from 'electron'

import { createIpcRegistration } from '../ipc/ipc-registration.ts'
import type { ProfileController } from '../app/profile-controller.ts'
import type { ProfileResources } from '../app/profile-services.ts'
import { LocalOperationError, localErrorMessage } from '../storage/local-error.ts'
import { ToolExecutionError } from '../tools/tool-registry.ts'

export const registerMcpIpc = (controller: ProfileController, window: BrowserWindow, url: string): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  const reads = new Map<string, AbortController>()
  const use = <T>(input: LocalScopeInput, operation: (resources: ProfileResources) => T | Promise<T>): Promise<T> =>
    controller.use((resources) => {
      if (resources.scope.scopeId !== input.scopeId || resources.scope.generation !== input.generation || !resources.mcp) throw new LocalOperationError('MCP Profile 已改变，请刷新设置。')
      return operation(resources)
    })
  const checked = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation()
    } catch (error: unknown) {
      // External errors are sanitized by the service; storage errors use local guidance.
      // eslint-disable-next-line preserve-caught-error
      throw new Error(error instanceof ToolExecutionError ? error.message : localErrorMessage(error, 'MCP 操作失败，请刷新设置并查看连接诊断。'))
    }
  }
  registration.input(mcpMethodChannels.getMcpSettings, mcpMethodInputs.getMcpSettings, (input) => checked(() => use(input, (resources) => resources.mcp!.view())))
  registration.input(mcpMethodChannels.saveMcpSettings, mcpMethodInputs.saveMcpSettings, (input) => checked(() => use(input, (resources) => resources.mcp!.save(input))))
  registration.input(mcpMethodChannels.reconnectMcp, mcpMethodInputs.reconnectMcp, (input) => checked(() => use(input, (resources) => resources.mcp!.reconnect(input.serverName))))
  registration.input(mcpMethodChannels.requestMcpResource, mcpMethodInputs.requestMcpResource, (input) =>
    checked(async () => {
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
    }),
  )
  registration.input(mcpMethodChannels.cancelMcpResource, mcpMethodInputs.cancelMcpResource, (input) =>
    checked(() =>
      use(input, () => {
        const abort = reads.get(input.requestId)
        abort?.abort()
        return !!abort
      }),
    ),
  )
  return (): void => {
    registration.dispose()
    reads.forEach((abort) => abort.abort())
    reads.clear()
  }
}
