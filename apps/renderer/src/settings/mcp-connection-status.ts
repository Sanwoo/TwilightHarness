/** Shared display status for MCP server inventory rows and detail headings. */

import type { McpServer, McpSettings } from '@workspace/shared/capabilities'

const phases = { disabled: '已停用', connecting: '连接中', connected: '已连接', reconnecting: '等待重连', failed: '连接失败', closing: '关闭中' } as const

export const mcpServerStatus = (server: McpServer, state: McpSettings['connections'][number] | undefined): string => {
  if (!state) return server.enabled ? '等待连接' : '已停用'
  const phase = phases[state.phase]
  if (state.phase === 'disabled') return phase
  const tools = `${state.tools.length} 个工具`
  return state.attempt ? `${phase} · ${tools} · 重连 ${state.attempt}/10` : `${phase} · ${tools}`
}
