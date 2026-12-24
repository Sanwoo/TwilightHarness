import { createHash } from 'node:crypto'
import { type JsonValue, canonicalJson, JsonValueSchema } from '@workspace/shared/common'
import type { ToolContent } from '@workspace/shared/capabilities'
import type { OperationApprovalScope } from '@workspace/shared/tasks'
import type { CallToolResult, Tool } from '@modelcontextprotocol/client'
import { admitMcpSchema } from './mcp-schema.ts'
import { ToolExecutionError, type ToolDefinition, type ToolContext } from '../../execution/tools/tool-registry.ts'

/** Fixed DSH identity rule: public names are never parsed back into wire names. */
const mcpToolName = (server: string, wire: string): string => {
  const joined = `mcp__${server}__${wire}`
  const normalized = joined.replace(/[^A-Za-z0-9_-]/g, '_')
  if (normalized === joined && normalized.length <= 64) return normalized
  return `${normalized.slice(0, 51)}_${createHash('sha256').update(`${server}\0${wire}`).digest('hex').slice(0, 12)}`
}

export const mcpApproval = (server: string, operation: string, context: ToolContext): OperationApprovalScope | undefined =>
  context.permissionPreset === 'danger-full-access'
    ? undefined
    : {
        operation: `MCP · ${operation}`.slice(0, 300),
        target: server,
        scope: '此次调用及其参数；外部服务权限由服务自身管理',
        permissions: ['mcp:external'],
        reason: '外部 MCP 服务可访问其自身文件、网络及账户；本机工作区沙箱不能限制远端副作用。',
      }

const asResult = (value: JsonValue): CallToolResult => value as unknown as CallToolResult
const textBlock = (text: string): ToolContent[number] => ({
  type: 'text',
  text: text.length > 900000 ? `${text.slice(0, 900000)}\n[MCP model projection truncated; complete data retained in canonical result]` : text,
})
const project = (result: CallToolResult, images?: ToolContent[number][]): ToolContent => {
  let index = 0
  return result.content.map((part): ToolContent[number] => {
    if (part.type === 'text') return textBlock(part.text)
    if (part.type === 'resource_link') return textBlock(`[resource link: ${part.name}] ${part.uri}`)
    if (part.type === 'image') return images?.[index++] ?? textBlock(`[image unavailable: ${part.mimeType}; current model or attachment service does not admit images]`)
    return textBlock(`[unsupported MCP content: ${part.type}; payload retained in canonical result]`)
  })
}

/** Opt into concurrent batches only for explicitly read-only or non-destructive idempotent local tools. */
const mcpConcurrencySafe = (tool: Tool): boolean => {
  const annotations = tool.annotations
  return annotations?.readOnlyHint === true || (annotations?.idempotentHint === true && annotations?.destructiveHint === false && annotations?.openWorldHint === false)
}

export const createMcpTool = (server: string, tool: Tool, call: (args: Record<string, unknown>, context: ToolContext) => Promise<CallToolResult>): ToolDefinition => ({
  name: mcpToolName(server, tool.name),
  isConcurrencySafe: (): boolean => mcpConcurrencySafe(tool),
  version: createHash('sha256').update(canonicalJson(tool)).digest('hex').slice(0, 16),
  description: (tool.description ?? `MCP ${server}: ${tool.name}`).slice(0, 500),
  parameters: admitMcpSchema(tool.inputSchema),
  roles: ['main', 'agent'],
  approval: (_args, context) => mcpApproval(server, tool.name, context),
  execute: async (args, context) => {
    if (tool.execution?.taskSupport === 'required') throw new ToolExecutionError('MCP_TASK_UNSUPPORTED', '此 MCP 工具强制要求 task execution，当前不支持。')
    return call(args as Record<string, unknown>, context)
  },
  output: {
    schema: JsonValueSchema,
    render: (_args, value) => project(asResult(value)),
    presentation: () => ({ renderer: 'mcp', data: { serverName: server, wireName: tool.name } }),
    failure: (value) => (asResult(value).isError ? { code: 'MCP_TOOL_ERROR', name: 'McpToolError', message: 'MCP 服务报告工具执行失败；参见有序内容。' } : undefined),
    project: async (_args, value, context) => {
      const result = asResult(value)
      const blocks = result.content.filter((part) => part.type === 'image')
      if (!blocks.length || result.isError || !context.attachments.saveImages) return project(result)
      try {
        const decoded = blocks.map((block) => {
          if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(block.mimeType)) throw new Error('unsupported image MIME type')
          const data = Buffer.from(block.data, 'base64')
          if (!data.length || data.toString('base64') !== block.data) throw new Error('invalid canonical base64')
          return { data, mediaType: block.mimeType as import('@workspace/shared/capabilities').ImageAttachmentRef['mediaType'], name: 'MCP image' }
        })
        context.signal.throwIfAborted()
        const refs = await context.attachments.saveImages(decoded)
        context.signal.throwIfAborted()
        return project(
          result,
          refs.map((ref) => ({ type: 'image', ref: context.attachments.handle(ref) })),
        )
      } catch (error: unknown) {
        context.signal.throwIfAborted()
        const reason = error instanceof Error ? error.message.slice(0, 200) : 'image admission failed'
        return project(
          result,
          blocks.map((block) => textBlock(`[image unavailable: ${block.mimeType}; ${reason}]`)),
        )
      }
    },
  },
})

export const renderMcpResource = (value: JsonValue): ToolContent => {
  const result = value as { contents?: { text?: string; uri: string; blob?: string; mimeType?: string }[] }
  if (!result.contents) return [textBlock(JSON.stringify(value))]
  return result.contents.map((item) =>
    textBlock(typeof item.text === 'string' ? `${item.uri}\n${item.text}` : `[unsupported MCP resource blob: ${item.uri}; ${item.mimeType ?? 'unknown MIME'}; payload retained in canonical result]`),
  )
}
