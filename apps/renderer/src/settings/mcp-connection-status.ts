/** Shared display status and diagnostic summary for MCP server inventory rows and dialogs. */

import type { McpServer, McpSettings } from '@workspace/shared/capabilities'

type McpConnection = McpSettings['connections'][number]

const phases = { disabled: '已停用', connecting: '连接中', connected: '已连接', reconnecting: '连接中', failed: '连接失败', closing: '关闭中' } as const

export const mcpServerStatus = (server: McpServer, state: McpConnection | undefined): string => {
  if (!state) return server.enabled ? '连接中' : '已停用'
  const phase = phases[state.phase]
  if (state.phase === 'disabled') return phase
  const tools = `${state.tools.length} 个工具`
  return state.attempt ? `${phase} · ${tools} · 重连 ${state.attempt}/10` : `${phase} · ${tools}`
}

export const mcpServerStatusClass = (state: McpConnection | undefined): string =>
  state?.phase === 'failed' ? 'settings-row-meta is-error' : state?.phase === 'reconnecting' ? 'settings-row-meta is-warning' : 'settings-row-meta'

export const mcpConnectionDiagnostic = (state: McpConnection | undefined): string => state?.diagnostic?.trim() ?? ''
