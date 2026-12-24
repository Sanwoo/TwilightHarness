/**
 * Module: capabilities/native/agent-desktop-cli
 * Responsibility: run the packaged agent-desktop CLI with bounded JSON envelopes and cancellation support.
 * Boundary: child-process adapter only; desktop state and protocol semantics stay in the helper.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import type { JsonValue } from '@workspace/shared/common'

/** Typed failure carrying the helper protocol error code. */
export class AgentDesktopError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'AgentDesktopError'
    this.code = code
  }
}

let activeChild: ChildProcess | undefined

/** Terminate the in-flight CLI child for host cancellation. */
export const killAgentDesktopChild = (): void => {
  if (!activeChild || activeChild.killed) return
  try {
    activeChild.kill('SIGKILL')
  } catch {
    // The child may already have exited.
  }
}

const asJson = (value: unknown): JsonValue => value as JsonValue

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const parseEnvelope = (text: string, stderr: string, code: number | null, command: string): JsonValue => {
  let envelope: { ok?: boolean; data?: unknown; error?: { code?: string; message?: string; suggestion?: string } }
  try {
    envelope = JSON.parse(text) as typeof envelope
  } catch {
    throw new AgentDesktopError('NATIVE_ERROR', `agent-desktop ${command} exited ${code ?? 'unknown'}: ${stderr.slice(0, 500) || text.slice(0, 500)}`)
  }
  if (envelope.ok === true) return asJson(envelope.data ?? null)
  const error = envelope.error ?? {}
  throw new AgentDesktopError(error.code ?? 'NATIVE_ERROR', `${error.message ?? 'agent-desktop failed'}${error.suggestion ? ` ${error.suggestion}` : ''}`.slice(0, 2000))
}

const runEnvelope = (binary: string, args: string[], input: string | undefined, timeoutMs: number): Promise<JsonValue> =>
  new Promise((resolve, reject) => {
    const command = args[0] ?? ''
    const child = spawn(binary, args, {
      cwd: process.cwd(),
      env: { ...process.env, PATH: `${process.env.PATH ?? ''}:/usr/bin:/bin:/usr/sbin:/sbin` },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    activeChild = child
    const chunks: Buffer[] = []
    const errors: Buffer[] = []
    let bytes = 0
    const finish = (error?: AgentDesktopError, value?: JsonValue): void => {
      clearTimeout(timer)
      if (activeChild === child) activeChild = undefined
      if (error) reject(error)
      else resolve(value ?? null)
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish(new AgentDesktopError('NATIVE_TIMEOUT', `agent-desktop ${command} timed out`))
    }, timeoutMs)
    child.stdout?.on('data', (chunk: Buffer): void => {
      bytes += chunk.length
      if (bytes > 64 * 1024 * 1024) {
        child.kill('SIGKILL')
        finish(new AgentDesktopError('NATIVE_RESPONSE_LIMIT', 'agent-desktop response exceeded 64 MiB'))
      } else chunks.push(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer): void => {
      errors.push(chunk)
    })
    child.once('error', (error): void => finish(new AgentDesktopError('NATIVE_UNAVAILABLE', errorMessage(error))))
    child.once('close', (code, signal): void => {
      if (signal !== null) return finish(new AgentDesktopError('NATIVE_CANCELLED', 'Helper operation cancelled'))
      try {
        finish(undefined, parseEnvelope(Buffer.concat(chunks).toString('utf8').trim(), Buffer.concat(errors).toString('utf8'), code, command))
      } catch (error: unknown) {
        finish(error instanceof AgentDesktopError ? error : new AgentDesktopError('NATIVE_ERROR', errorMessage(error)))
      }
    })
    child.stdin?.on('error', () => {})
    if (input !== undefined) child.stdin?.end(input)
    else child.stdin?.end()
  })

/** Run one agent-desktop CLI command and return its envelope data. */
export const runAgentDesktop = async (binary: string, session: string, command: string[], options: { input?: string; timeoutMs?: number } = {}): Promise<JsonValue> => {
  const args = [...command, '--session', session]
  return runEnvelope(binary, args, options.input, options.timeoutMs ?? 30000)
}
