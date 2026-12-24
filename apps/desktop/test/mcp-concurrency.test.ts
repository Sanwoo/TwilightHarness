import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Tool } from '@modelcontextprotocol/client'
import { createMcpTool } from '../src/capabilities/mcp/mcp-tools.ts'

type Annotations = Tool['annotations']
const tool = (annotations?: Annotations) =>
  createMcpTool('server', { name: 'tool', inputSchema: { type: 'object' }, description: 'Tool', ...(annotations ? { annotations } : {}) }, async () => ({ content: [] }))

test('MCP tools opt into parallel batches only for explicit safe annotations', (): void => {
  assert.equal(tool({ readOnlyHint: true }).isConcurrencySafe?.(null), true)
  assert.equal(tool({ idempotentHint: true, destructiveHint: false, openWorldHint: false }).isConcurrencySafe?.(null), true)
  assert.equal(tool({ idempotentHint: true, destructiveHint: true, openWorldHint: false }).isConcurrencySafe?.(null), false)
  assert.equal(tool({ idempotentHint: true, destructiveHint: false, openWorldHint: true }).isConcurrencySafe?.(null), false)
  assert.equal(tool({ readOnlyHint: false, idempotentHint: true }).isConcurrencySafe?.(null), false)
  assert.equal(tool().isConcurrencySafe?.(null), false)
})
