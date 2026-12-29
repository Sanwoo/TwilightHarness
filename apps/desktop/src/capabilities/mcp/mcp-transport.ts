import { ReadBuffer, serializeMessage, StreamableHTTPClientTransport, type AuthProvider, type JSONRPCMessage, type OAuthClientProvider, type Transport } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { mcpLimits, type McpServer } from '@workspace/shared/capabilities'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import type { ManagedProcess, ProcessHost } from '../../platform/process/process-host.ts'

export const mcpMaxBytes = mcpLimits.maxMessageBytes

/** Keep the SDK's stdio identity/codec; the process host owns spawn, scrubbed environment and tree teardown. */
class ManagedStdioTransport extends StdioClientTransport {
  private readonly host: ProcessHost
  private readonly config: Extract<McpServer, { transport: 'stdio' }>
  private readonly env: Record<string, string>
  private readonly abort = new AbortController()
  private readonly buffer = new ReadBuffer({ maxBufferSize: mcpMaxBytes })
  private starting?: Promise<void>
  private handle?: ManagedProcess
  private closed = false
  private notified = false
  private cleanupFailed = false

  constructor(host: ProcessHost, config: Extract<McpServer, { transport: 'stdio' }>, env: Record<string, string>) {
    super({ command: config.command, args: config.args, stderr: 'pipe' })
    this.host = host
    this.config = config
    this.env = env
  }

  override start = (): Promise<void> => {
    if (this.starting || this.closed) return Promise.reject(new Error('MCP transport already started or closed'))
    return (this.starting = (async (): Promise<void> => {
      const cwd = await realpath(this.config.cwd ?? homedir())
      this.handle = await this.host.start(
        { executable: this.config.command, args: this.config.args, cwd, policy: { mode: 'danger-full-access', workspaceRoot: cwd, additionalWritableRoots: [] }, timeoutMs: 60000, pty: false },
        this.abort.signal,
        undefined,
        undefined,
        (chunk, truncated): void => {
          if (this.closed || chunk.stream !== 'stdout') return
          try {
            if (truncated) throw new Error('MCP stdio output exceeded its buffer limit')
            this.buffer.append(Buffer.from(chunk.text))
            let message: JSONRPCMessage | null
            while ((message = this.buffer.readMessage())) this.onmessage?.(message)
          } catch {
            this.onerror?.(new Error('MCP stdio frame is invalid or exceeds 8 MiB'))
            void this.close().catch((): void => {
              this.onerror?.(new Error('MCP process shutdown could not be confirmed'))
            })
          }
        },
        { env: this.env, ownerDeadline: true, maxOutputBytes: 12 * 1024 * 1024 },
      )
      void this.handle.result
        .then(async (result): Promise<void> => {
          this.cleanupFailed = result.error?.code === 'PROCESS_HOST_FAILED'
          await this.handle!.release()
          this.notifyClosed()
        })
        .catch((): void => {
          this.cleanupFailed = true
          this.onerror?.(new Error('MCP process cleanup failed'))
          this.notifyClosed()
        })
      if (this.closed) await this.handle.cancel('MCP transport closed during startup')
    })())
  }

  override send = async (message: JSONRPCMessage): Promise<void> => {
    if (this.closed || !this.handle) throw new Error('MCP transport unavailable')
    const text = serializeMessage(message)
    if (Buffer.byteLength(text) > mcpMaxBytes) throw new Error('MCP request exceeds 8 MiB')
    // The process host bounds each stdin frame; preserve UTF-16 pairs across frame boundaries.
    for (let offset = 0; offset < text.length;) {
      let end = Math.min(offset + 16000, text.length)
      if (/[\uD800-\uDBFF]/.test(text[end - 1]!)) end--
      this.handle.input(text.slice(offset, end))
      offset = end
    }
  }

  override close = async (): Promise<void> => {
    this.closed = true
    this.abort.abort()
    await this.starting?.catch((): void => {})
    await this.handle?.release()
    this.buffer.clear()
    this.notifyClosed()
    if (this.cleanupFailed) throw new Error('MCP process shutdown could not be confirmed')
  }

  private notifyClosed = (): void => {
    if (this.notified) return
    this.notified = true
    this.closed = true
    this.onclose?.()
  }
}

export const createMcpTransport = (config: McpServer, values: Record<string, string>, host: ProcessHost, authProvider?: AuthProvider | OAuthClientProvider): Transport => {
  if (config.transport === 'stdio') return new ManagedStdioTransport(host, config, values)
  return new StreamableHTTPClientTransport(new URL(config.url), {
    requestInit: { headers: values, redirect: 'error' },
    ...(authProvider ? { authProvider } : {}),
    fetch: async (input, init): Promise<Response> => {
      const response = await fetch(input, { ...init, redirect: 'error' })
      if (!response.body) return response
      const reader = response.body.getReader()
      let bytes = 0
      return new Response(
        new ReadableStream<Uint8Array>({
          pull: async (controller): Promise<void> => {
            try {
              const next = await reader.read()
              if (next.done) {
                controller.close()
                return
              }
              bytes += next.value.byteLength
              if (bytes > mcpMaxBytes) {
                await reader.cancel()
                throw new Error('MCP HTTP response exceeds 8 MiB')
              }
              controller.enqueue(next.value)
            } catch (error: unknown) {
              controller.error(error)
            }
          },
          cancel: async (): Promise<void> => {
            await reader.cancel()
          },
        }),
        { status: response.status, statusText: response.statusText, headers: response.headers },
      )
    },
  })
}
