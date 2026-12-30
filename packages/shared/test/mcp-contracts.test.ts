import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ManualMcpServerSchema, McpOAuthStatusSchema, mcpMethods } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'

const stdio = { serverName: 'local', enabled: true, transport: 'stdio' as const, command: 'npx', args: ['server'], env: {} }
const manualOAuth = {
  serverName: 'remote',
  enabled: true,
  transport: 'streamable-http' as const,
  url: 'https://mcp.example.com/mcp',
  headers: {},
  oauth: { type: 'oauth' as const, discovery: true, client: { mode: 'dcr' as const } },
}

test('manual MCP server schema accepts OAuth config and keeps exact plugin isolation', (): void => {
  assert.doesNotThrow(() => parseDto(ManualMcpServerSchema, stdio))
  assert.doesNotThrow(() => parseDto(ManualMcpServerSchema, manualOAuth))
  assert.throws(() => parseDto(ManualMcpServerSchema, { ...manualOAuth, authScope: 'plugin' }), /Invalid/)
  assert.throws(() => parseDto(ManualMcpServerSchema, { ...manualOAuth, oauth: { ...manualOAuth.oauth, authScope: 'plugin' } }), /Invalid/)
  assert.throws(() => parseDto(ManualMcpServerSchema, { ...manualOAuth, oauth: { ...manualOAuth.oauth, client: { mode: 'dcr', clientSecret: 'secret' } } }), /Invalid/)
  assert.throws(() => parseDto(ManualMcpServerSchema, { ...manualOAuth, extra: true }), /Invalid/)
})

test('manual MCP OAuth IPC keeps exact scope/server inputs and boolean status output', (): void => {
  const scope = { scopeId: 'scope', generation: 'generation' }
  for (const method of [mcpMethods.getMcpOAuthStatus, mcpMethods.authorizeMcpOAuth, mcpMethods.clearMcpOAuth]) {
    assert.doesNotThrow(() => parseDto(method.input, { ...scope, serverName: 'remote' }))
    assert.throws(() => parseDto(method.input, { ...scope, serverName: 'remote', oauth: manualOAuth.oauth }), /Invalid/)
    assert.throws(() => parseDto(method.input, { ...scope, serverName: '' }), /Invalid/)
  }
  assert.doesNotThrow(() => parseDto(McpOAuthStatusSchema, { authorized: true }))
  assert.throws(() => parseDto(McpOAuthStatusSchema, { authorized: 'yes' }), /Invalid/)
})
