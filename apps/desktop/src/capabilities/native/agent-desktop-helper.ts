/**
 * Module: capabilities/native/agent-desktop-helper
 * Responsibility: JSONL helper entry bridging NativeRuntime requests to agent-desktop-backed native service methods.
 * Boundary: no Electron, persistence or IPC; only helper stdio protocol and CLI adapter calls.
 */
import readline from 'node:readline'
import { AgentDesktopError, killAgentDesktopChild } from './agent-desktop-cli.ts'
import { createNativeHelperState, handleNativeServiceMethod } from './agent-desktop-service.ts'
import { cancelActiveXa11yAction } from './agent-desktop-xa11y.ts'

interface HelperConfig {
  binary: string
  session: string
}

const parseConfig = (raw: string | undefined): HelperConfig => {
  if (!raw) throw new Error('Missing helper configuration')
  const value = JSON.parse(raw) as Partial<HelperConfig>
  if (typeof value.binary !== 'string' || !value.binary || typeof value.session !== 'string' || !value.session) throw new Error('Invalid helper configuration')
  return { binary: value.binary, session: value.session }
}

const config = parseConfig(process.argv[2])
const state = createNativeHelperState(config.binary, config.session)
let active: { id: string; cancelled: boolean } | undefined

const send = (frame: unknown): void => {
  process.stdout.write(`${JSON.stringify(frame)}\n`)
}

const errorCode = (error: unknown): string => {
  if (error instanceof AgentDesktopError) return error.code
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : 'NATIVE_ERROR'
}

const translateCode = (code: string): string => {
  switch (code) {
    case 'PERM_DENIED':
      return 'PERMISSION_DENIED'
    case 'STALE_REF':
      return 'STALE_SNAPSHOT'
    case 'INVALID_ARGS':
      return 'INVALID_ARGUMENT'
    case 'APP_NOT_FOUND':
      return 'APP_UNAVAILABLE'
    case 'WINDOW_NOT_FOUND':
      return 'WINDOW_UNAVAILABLE'
    case 'ACTION_FAILED':
      return 'NATIVE_ERROR'
    default:
      return code
  }
}

const errorFrame = (id: string | null, error: unknown): void => {
  const code = translateCode(errorCode(error))
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 2000)
  send({ id, error: { code, message } })
}

const handleRequest = async (raw: { id: string; method: string; params?: unknown }): Promise<void> => {
  const id = raw.id
  active = { id, cancelled: false }
  try {
    const params = raw.params !== null && typeof raw.params === 'object' && !Array.isArray(raw.params) ? (raw.params as Record<string, unknown>) : {}
    const result = await handleNativeServiceMethod(state, raw.method, params)
    if (!active?.cancelled) send({ id, result })
  } catch (error: unknown) {
    if (!active?.cancelled) errorFrame(id, error)
  } finally {
    if (active?.id === id) active = undefined
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false })
rl.on('line', (line): void => {
  if (line.trim().length === 0) return
  let message: Record<string, unknown>
  try {
    message = JSON.parse(line) as Record<string, unknown>
  } catch {
    errorFrame(null, new AgentDesktopError('INVALID_REQUEST', 'Invalid helper request JSON'))
    return
  }
  if (message['type'] === 'cancel') {
    if (active && message['id'] === active.id) {
      const id = active.id
      active.cancelled = true
      killAgentDesktopChild()
      void cancelActiveXa11yAction().finally((): void => {
        send({ id, error: { code: 'NATIVE_CANCELLED', message: 'Helper operation cancelled' } })
      })
    }
    return
  }
  if (typeof message['id'] !== 'string' || typeof message['method'] !== 'string') {
    errorFrame(typeof message['id'] === 'string' ? message['id'] : null, new AgentDesktopError('INVALID_REQUEST', 'Expected id, method and params'))
    return
  }
  void handleRequest(message as { id: string; method: string; params?: unknown })
})
rl.on('close', (): void => {
  killAgentDesktopChild()
  void cancelActiveXa11yAction().finally((): void => process.exit(0))
})
