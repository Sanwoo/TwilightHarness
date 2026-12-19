/**
 * Shared MCP resource tool definitions admitted to the registry for currently enabled servers.
 * Schemas constrain server names and URI length before resource reads reach any connection.
 */
import type { JsonValue } from '@workspace/shared/common'
import { JsonValueSchema } from '@workspace/shared/common'
import type { McpResourceRequest, McpServer } from '@workspace/shared/capabilities'
import { Type } from 'typebox'
import type { ToolDefinition } from '../../execution/tools/tool-registry.ts'
import { mcpApproval, renderMcpResource } from './mcp-tools.ts'

/** Build the shared list/read MCP resource tool definitions for enabled servers. */
export const buildMcpResourceDefinitions = (servers: McpServer[], resource: (request: McpResourceRequest, signal: AbortSignal) => Promise<JsonValue>): ToolDefinition[] => {
  const server = Type.Enum(servers.map((entry) => entry.serverName))
  return servers.length
    ? [
        {
          name: 'list_mcp_resources',
          method: 'resources/list',
          description: 'List shared resources of an enabled MCP server, across all pages.',
          parameters: Type.Object({ serverName: server }, { additionalProperties: false }),
        },
        {
          name: 'list_mcp_resource_templates',
          method: 'resources/templates/list',
          description: 'List URI templates of an enabled MCP server, across all pages.',
          parameters: Type.Object({ serverName: server }, { additionalProperties: false }),
        },
        {
          name: 'read_mcp_resource',
          method: 'resources/read',
          description: 'Read a listed resource URI or a URI matching a listed MCP resource template. Maximum 8 MiB.',
          parameters: Type.Object({ serverName: server, uri: Type.String({ minLength: 1, maxLength: 8192 }) }, { additionalProperties: false }),
        },
      ].map((entry): ToolDefinition => ({
        name: entry.name,
        version: '1.0.0',
        description: entry.description,
        parameters: entry.parameters,
        roles: ['main', 'agent'],
        approval: (args, context) => mcpApproval((args as { serverName: string }).serverName, entry.method, context),
        execute: (args, context) => resource({ ...(args as { serverName: string; uri: string }), method: entry.method } as McpResourceRequest, context.signal),
        output: { schema: JsonValueSchema, render: (_args, value) => renderMcpResource(value) },
      }))
    : []
}
