/**
 * Module: capabilities/web/opencode/mcp
 * Responsibility: OpenCode-compatible MCP JSON-RPC/SSE transport for copied keyless search providers.
 * Boundary: copied logic from OpenCode v2.6.6 (MIT); only the Effect HttpClient/plugin shell is adapted to Twilight's undici fetch.
 */
import type { Response } from 'undici'
import type { Headers as UndiciHeaders } from 'undici'
import type { Static, TSchema } from 'typebox'
import { parseDto } from '@workspace/shared/common'
import { readWebBody } from '../web-http.ts'
import { McpToolStatusSchema } from './responses.ts'

export const MAX_RESPONSE_BYTES = 256 * 1024
export const MCP_TIMEOUT_MS = 25_000

export interface OpenCodeHttp {
  fetch: (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal; redirect?: 'error' | 'follow' | 'manual' }) => Promise<Response>
}

export class WebSearchMcpToolError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WebSearchMcp.ToolError'
  }
}

export class WebSearchHttpError extends Error {
  readonly status: number
  readonly headers: UndiciHeaders
  constructor(status: number, headers: UndiciHeaders) {
    super(`HTTP ${status}`)
    this.name = 'WebSearch.HttpError'
    this.status = status
    this.headers = headers
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

export const withTimeout = <T>(label: string, signal: AbortSignal | undefined, operation: (signal: AbortSignal) => Promise<T>): Promise<T> => {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout((): void => {
    timedOut = true
    controller.abort(new Error(`${label} request timed out`))
  }, MCP_TIMEOUT_MS)
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  return operation(combined)
    .catch((error: unknown): never => {
      if (timedOut) throw new Error(`${label} request timed out`)
      throw error
    })
    .finally((): void => clearTimeout(timer))
}

export const postJson = (
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
  accept = 'application/json, text/event-stream',
): { url: string; init: { method: string; headers: Record<string, string>; body: string; redirect: 'error' } } => ({
  url,
  init: {
    method: 'POST',
    headers: { accept, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    redirect: 'error',
  },
})

const extractResult = (body: string): { readonly result: unknown } | { readonly error: Error } | undefined => {
  const parse = (payload: string): { readonly result: unknown } | { readonly error: Error } | undefined => {
    const trimmed = payload.trim()
    if (!trimmed.startsWith('{')) return undefined
    let message: unknown
    try {
      message = JSON.parse(trimmed)
    } catch {
      return undefined
    }
    if (!isRecord(message) || !('id' in message) || 'method' in message) return undefined
    if (isRecord(message.error))
      return {
        error: new Error(typeof message.error.message === 'string' ? message.error.message : 'MCP request failed'),
      }
    if (!('result' in message)) return undefined
    return { result: message.result }
  }
  const plain = parse(body)
  if (plain) return plain
  let response = undefined as { readonly result: unknown } | { readonly error: Error } | undefined
  let data: string[] = []
  const dispatch = (): void => {
    if (!data.length) return
    const payload = data.join('\n')
    data = []
    if (!response) response = parse(payload)
  }
  for (const line of body.split(/\r\n|\r|\n/)) {
    if (line === '') {
      dispatch()
      continue
    }
    if (line.startsWith(':')) continue
    const colon = line.indexOf(':')
    const field = colon < 0 ? line : line.slice(0, colon)
    let value = colon < 0 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'data') data.push(value)
  }
  dispatch()
  return response
}

export const readResponseBody = async (response: Response): Promise<string> => {
  const read = await readWebBody(response, MAX_RESPONSE_BYTES, false)
  return read.bytes.toString('utf8')
}

export const mcpCall = async <T extends TSchema>(
  http: OpenCodeHttp,
  url: string,
  tool: string,
  value: Record<string, unknown>,
  headers: Record<string, string>,
  signal: AbortSignal,
  output: T,
): Promise<Static<T> | undefined> =>
  withTimeout(tool, signal, async (timeoutSignal): Promise<Static<T> | undefined> => {
    const request = postJson(url, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: value } }, headers)
    const response = await http.fetch(request.url, { ...request.init, signal: timeoutSignal })
    if (!response.ok) {
      await response.body?.cancel()
      throw new WebSearchHttpError(response.status, response.headers)
    }
    const text = await readResponseBody(response)
    const extracted = extractResult(text)
    if (!extracted) return undefined
    if ('error' in extracted) throw extracted.error
    const status = parseDto(McpToolStatusSchema, extracted.result)
    if (status.isError) throw new WebSearchMcpToolError(status.content?.flatMap((item): string[] => (item.text ? [item.text] : [])).join('\n') || `${tool} returned an error`)
    return parseDto(output, extracted.result)
  })
