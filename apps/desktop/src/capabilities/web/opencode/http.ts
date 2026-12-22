/**
 * Module: capabilities/web/opencode/http
 * Responsibility: thin undici fetch adapter for the copied OpenCode MCP transport.
 * Boundary: network only; no provider logic lives here.
 */
import type { OpenCodeHttp } from './mcp.ts'

/** Thin undici adapter for the copied OpenCode MCP transport. */
export const mcpHttp = (): OpenCodeHttp => ({
  fetch: async (input, init) => {
    const { fetch } = await import('undici')
    return fetch(input, init)
  },
})
