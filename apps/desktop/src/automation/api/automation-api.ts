/**
 * Module: automation/api/automation-api
 * Responsibility: profile-owned loopback HTTP automation API, bearer auth, rate/body limits and schedule runNow dispatch.
 * Boundary: only loopback IPv4 listener and source='api' schedule runs; never manages schedules/events or exposes secrets in errors/logs.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { canonicalJson, createSerialQueue, parseDto } from '@workspace/shared/common'
import {
  AutomationApiSaveInput,
  AutomationApiSettingsSchema,
  type AutomationApiSaveResult,
  type AutomationApiSettings,
  type AutomationApiView,
  type LocalInput,
  type LocalScopeInput,
} from '@workspace/shared/shell'
import { ScheduleInputError, type ScheduleRun } from '@workspace/shared/schedules'
import { LocalOperationError, RevisionConflict } from '../../storage/local-error.ts'
import type { Schedules } from '../schedules/schedule-service.ts'
import { ScheduleTargetUnavailableError } from '../schedules/schedule-errors.ts'
import { automationApiTokenHint, type AutomationApiStorage, type AutomationApiTokenUpdate } from './automation-api-storage.ts'
import { AutomationApiScheduleCreateBodySchema, AutomationApiScheduleError, AutomationApiScheduleUpdateBodySchema, type AutomationApiScheduleManager } from './automation-api-schedules.ts'

export const AUTOMATION_API_HOST = '127.0.0.1'
export const AUTOMATION_API_BODY_LIMIT = 16 * 1024
export const AUTOMATION_API_RATE_LIMIT = 30
export const AUTOMATION_API_RATE_WINDOW_MS = 60_000
export const AUTOMATION_API_REQUEST_TIMEOUT_MS = 10_000

/** IPv4 loopback plus IPv6-mapped loopback addresses; everything else is rejected before auth. */
export const isLoopbackRemoteAddress = (address: string | undefined): boolean => address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'

const tokenDigest = (value: string): Buffer => createHash('sha256').update(value).digest()
const tokenEqual = (provided: string, expected: string): boolean => timingSafeEqual(tokenDigest(provided), tokenDigest(expected))
const generateToken = (): string => randomBytes(32).toString('base64url')
const localIdPattern = /^[A-Za-z0-9_-]{1,128}$/

class ApiRequestError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

interface ServerBinding {
  server: Server
  port: number
  token: string
  ready: boolean
  rate: Map<string, number[]>
}

interface ApiErrorBody {
  ok: false
  error: { code: string; message: string }
}

const sendJson = (response: ServerResponse, status: number, payload: unknown, headers: Record<string, string> = {}): void => {
  if (response.headersSent || response.writableEnded) return
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(body)),
    'x-content-type-options': 'nosniff',
    ...headers,
  })
  response.end(body)
}

const sendError = (response: ServerResponse, status: number, code: string, message: string, headers: Record<string, string> = {}): void => {
  const payload: ApiErrorBody = { ok: false, error: { code, message } }
  sendJson(response, status, payload, headers)
}

const headerValue = (headers: IncomingHttpHeaders, name: string): string | undefined => {
  const value = headers[name]
  if (typeof value === 'string') return value
  return Array.isArray(value) ? value[0] : undefined
}

type BodyMode = 'empty' | 'object'

const readJsonBody = (request: IncomingMessage, timeoutMs: number, mode: BodyMode): Promise<Record<string, unknown> | undefined> =>
  new Promise<Record<string, unknown> | undefined>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    const ignoreLateError = (): void => {}
    const timer = setTimeout((): void => {
      if (settled) return
      // Keep a no-op error listener for the later connection teardown after the 408 response flushes.
      request.on('error', ignoreLateError)
      fail(new ApiRequestError(408, 'request_timeout', 'Request body timed out.'))
    }, timeoutMs)
    timer.unref()
    const cleanup = (): void => {
      clearTimeout(timer)
      request.removeListener('data', onData)
      request.removeListener('end', onEnd)
      request.removeListener('aborted', onAborted)
      request.removeListener('error', onError)
    }
    const fail = (error: ApiRequestError): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const onData = (chunk: Buffer): void => {
      if (settled) return
      size += chunk.length
      if (size > AUTOMATION_API_BODY_LIMIT) {
        fail(new ApiRequestError(413, 'payload_too_large', 'Request body exceeds 16 KiB limit.'))
        request.resume()
        return
      }
      chunks.push(Buffer.from(chunk))
    }
    const onEnd = (): void => {
      if (settled) return
      const done = (): void => {
        settled = true
        cleanup()
      }
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) {
        if (mode === 'empty') {
          done()
          resolve(undefined)
          return
        }
        done()
        reject(new ApiRequestError(400, 'invalid_request', 'Request body must be a JSON object.'))
        return
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(text) as unknown
      } catch {
        done()
        reject(new ApiRequestError(400, 'invalid_request', mode === 'empty' ? 'Request body must be empty or a JSON empty object.' : 'Request body must be valid JSON.'))
        return
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        done()
        reject(new ApiRequestError(400, 'invalid_request', mode === 'empty' ? 'Request body must be empty or a JSON empty object.' : 'Request body must be a JSON object.'))
        return
      }
      if (mode === 'empty' && Object.keys(parsed).length > 0) {
        done()
        reject(new ApiRequestError(400, 'invalid_request', 'Request body must be empty or a JSON empty object.'))
        return
      }
      done()
      resolve(parsed as Record<string, unknown>)
    }
    const onAborted = (): void => fail(new ApiRequestError(400, 'invalid_request', 'Request aborted.'))
    const onError = (): void => fail(new ApiRequestError(400, 'invalid_request', 'Request failed.'))
    request.on('data', onData)
    request.on('end', onEnd)
    request.on('aborted', onAborted)
    request.on('error', onError)
  })

const authenticate = (request: IncomingMessage, response: ServerResponse, binding: ServerBinding): boolean => {
  const header = headerValue(request.headers, 'authorization')
  // RFC 7235 scheme is case-insensitive; reject blank/multi-token or extra whitespace in credentials.
  const match = header ? /^Bearer[ \t]+(\S+)$/i.exec(header) : null
  if (!match || !tokenEqual(match[1]!, binding.token)) {
    sendError(response, 401, 'unauthorized', 'Authentication required.', { 'www-authenticate': 'Bearer' })
    return false
  }
  return true
}

const allowRate = (binding: ServerBinding, response: ServerResponse, now: () => number): boolean => {
  const current = now()
  const key = tokenDigest(binding.token).toString('hex')
  const previous = binding.rate.get(key) ?? []
  const recent = previous.filter((stamp): boolean => current - stamp < AUTOMATION_API_RATE_WINDOW_MS)
  if (recent.length >= AUTOMATION_API_RATE_LIMIT) {
    binding.rate.set(key, recent)
    sendError(response, 429, 'rate_limited', 'Too many requests; retry later.', { 'retry-after': '60' })
    return false
  }
  recent.push(current)
  binding.rate.set(key, recent)
  return true
}

const scheduleErrorStatus = (error: unknown): { status: number; code: string; message: string } => {
  if (error instanceof ScheduleTargetUnavailableError || (error instanceof ScheduleInputError && error.code === 'subagent_session')) {
    return { status: 409, code: 'schedule_unavailable', message: 'Schedule target is unavailable.' }
  }
  if (error instanceof ScheduleInputError) return { status: 400, code: 'invalid_request', message: 'Schedule request is invalid.' }
  const message = error instanceof Error ? error.message : ''
  if (message === '项目不可用。' || message === '日程不存在。') return { status: 404, code: 'not_found', message: 'Schedule not found.' }
  if (message.includes('已停用或已结束')) return { status: 409, code: 'schedule_inactive', message: 'Schedule is inactive.' }
  if (message.includes('启动中的运行') || message.includes('正在投递')) return { status: 409, code: 'schedule_busy', message: 'Schedule is busy.' }
  return { status: 500, code: 'internal_error', message: 'Automation API could not run the schedule.' }
}

const decodeSegment = (value: string): string | undefined => {
  try {
    const decoded = decodeURIComponent(value)
    return localIdPattern.test(decoded) ? decoded : undefined
  } catch {
    return undefined
  }
}

type ApiRoute =
  | { kind: 'run'; projectId: string; scheduleId: string }
  | { kind: 'collection'; projectId: string }
  | { kind: 'item'; projectId: string; scheduleId: string }
  | { kind: 'action'; projectId: string; scheduleId: string; action: 'pause' | 'resume' }

const parseApiRoute = (pathname: string): ApiRoute | { invalid: true } | undefined => {
  const runMatch = /^\/v1\/projects\/([^/]+)\/schedules\/([^/]+)\/run$/.exec(pathname)
  if (runMatch) {
    const projectId = decodeSegment(runMatch[1]!)
    const scheduleId = decodeSegment(runMatch[2]!)
    return projectId && scheduleId ? { kind: 'run', projectId, scheduleId } : { invalid: true }
  }
  const actionMatch = /^\/v1\/projects\/([^/]+)\/schedules\/([^/]+)\/(pause|resume)$/.exec(pathname)
  if (actionMatch) {
    const projectId = decodeSegment(actionMatch[1]!)
    const scheduleId = decodeSegment(actionMatch[2]!)
    return projectId && scheduleId ? { kind: 'action', projectId, scheduleId, action: actionMatch[3] as 'pause' | 'resume' } : { invalid: true }
  }
  const itemMatch = /^\/v1\/projects\/([^/]+)\/schedules\/([^/]+)$/.exec(pathname)
  if (itemMatch) {
    const projectId = decodeSegment(itemMatch[1]!)
    const scheduleId = decodeSegment(itemMatch[2]!)
    return projectId && scheduleId ? { kind: 'item', projectId, scheduleId } : { invalid: true }
  }
  const collectionMatch = /^\/v1\/projects\/([^/]+)\/schedules$/.exec(pathname)
  if (collectionMatch) {
    const projectId = decodeSegment(collectionMatch[1]!)
    return projectId ? { kind: 'collection', projectId } : { invalid: true }
  }
  return undefined
}

const validateContentType = (request: IncomingMessage, response: ServerResponse): boolean => {
  const contentType = headerValue(request.headers, 'content-type')?.trim()
  if (contentType && !/^application\/json(?:\s*;|$)/i.test(contentType)) {
    sendError(response, 415, 'unsupported_media_type', 'Content-Type must be application/json or empty.')
    return false
  }
  return true
}

const readBodyOrSendError = async (
  request: IncomingMessage,
  response: ServerResponse,
  timeoutMs: number,
  mode: BodyMode,
): Promise<{ ok: true; body: Record<string, unknown> | undefined } | { ok: false }> => {
  if (!validateContentType(request, response)) return { ok: false }
  try {
    return { ok: true, body: await readJsonBody(request, timeoutMs, mode) }
  } catch (error: unknown) {
    if (error instanceof ApiRequestError) {
      if (error.status === 408) {
        response.once('finish', (): void => {
          request.destroy()
        })
        sendError(response, error.status, error.code, error.message, { connection: 'close' })
        return { ok: false }
      }
      sendError(response, error.status, error.code, error.message)
      return { ok: false }
    }
    sendError(response, 400, 'invalid_request', 'Invalid request body.')
    return { ok: false }
  }
}

const sendManageError = (response: ServerResponse, error: unknown): void => {
  if (error instanceof AutomationApiScheduleError) {
    sendError(response, error.status, error.code, error.message)
    return
  }
  sendError(response, 500, 'internal_error', 'Automation API could not manage the schedule.')
}

const sendParsedBodyError = (response: ServerResponse): void => {
  sendError(response, 400, 'invalid_request', 'Schedule request is invalid.')
}

const managementGuard = (allowed: () => boolean): (() => void) => {
  return (): void => {
    if (!allowed()) throw new AutomationApiScheduleError(403, 'manage_schedules_disabled', 'Schedule management is disabled.')
  }
}

const handleRequest = async (
  request: IncomingMessage,
  response: ServerResponse,
  binding: ServerBinding,
  schedules: () => Schedules | undefined,
  manage: () => AutomationApiScheduleManager | undefined,
  manageAllowed: () => boolean,
  timeoutMs: number,
  now: () => number,
): Promise<void> => {
  if (!isLoopbackRemoteAddress(request.socket.remoteAddress)) {
    sendError(response, 403, 'forbidden', 'Loopback clients only.')
    return
  }
  if (request.headers.origin !== undefined) {
    sendError(response, 403, 'forbidden', 'Browser Origin requests are not allowed.')
    return
  }
  if (!authenticate(request, response, binding)) return
  if (!binding.ready) {
    sendError(response, 503, 'service_unavailable', 'Automation API is not ready.')
    return
  }
  if (!allowRate(binding, response, now)) return
  let url: URL
  try {
    url = new URL(request.url ?? '/', `http://${AUTOMATION_API_HOST}`)
  } catch {
    sendError(response, 400, 'invalid_request', 'Invalid request URL.')
    return
  }
  if (url.pathname === '/v1/health') {
    if (request.method !== 'GET') {
      sendError(response, 405, 'method_not_allowed', 'Method not allowed.', { allow: 'GET' })
      return
    }
    sendJson(response, 200, { ok: true })
    return
  }
  const route = parseApiRoute(url.pathname)
  if (route === undefined) {
    sendError(response, 404, 'not_found', 'Not found.')
    return
  }
  if ('invalid' in route) {
    sendError(response, 400, 'invalid_request', 'Invalid schedule address.')
    return
  }
  const guard = managementGuard(manageAllowed)
  if (route.kind === 'run') {
    if (request.method !== 'POST') {
      sendError(response, 405, 'method_not_allowed', 'Method not allowed.', { allow: 'POST' })
      return
    }
    const parsedBody = await readBodyOrSendError(request, response, timeoutMs, 'empty')
    if (!parsedBody.ok) return
    const service = schedules()
    if (!service) {
      sendError(response, 503, 'service_unavailable', 'Schedule service is unavailable.')
      return
    }
    try {
      const run: ScheduleRun = await service.runNow({ projectId: route.projectId }, route.scheduleId, 'api')
      sendJson(response, 200, { ok: true, run })
    } catch (error: unknown) {
      const mapped = scheduleErrorStatus(error)
      sendError(response, mapped.status, mapped.code, mapped.message)
    }
    return
  }
  if (route.kind === 'action' && request.method !== 'POST') {
    sendError(response, 405, 'method_not_allowed', 'Method not allowed.', { allow: 'POST' })
    return
  }
  if (route.kind === 'collection' && request.method === 'GET') {
    if (!manageAllowed()) {
      sendError(response, 403, 'manage_schedules_disabled', 'Schedule management is disabled.')
      return
    }
    const manager = manage()
    if (!manager) {
      sendError(response, 503, 'service_unavailable', 'Schedule management is unavailable.')
      return
    }
    try {
      const result = manager.list(route.projectId, guard)
      sendJson(response, 200, { ok: true, ...result })
    } catch (error: unknown) {
      sendManageError(response, error)
    }
    return
  }
  const allowedMethod = route.kind === 'collection' ? 'GET, POST' : route.kind === 'item' ? 'PATCH, DELETE' : route.kind === 'action' ? 'POST' : undefined
  if (route.kind === 'collection' && request.method !== 'POST') {
    sendError(response, 405, 'method_not_allowed', 'Method not allowed.', { allow: allowedMethod ?? 'GET, POST' })
    return
  }
  if (route.kind === 'item' && request.method !== 'PATCH' && request.method !== 'DELETE') {
    sendError(response, 405, 'method_not_allowed', 'Method not allowed.', { allow: allowedMethod ?? 'PATCH, DELETE' })
    return
  }
  if (!manageAllowed()) {
    sendError(response, 403, 'manage_schedules_disabled', 'Schedule management is disabled.')
    return
  }
  const manager = manage()
  if (!manager) {
    sendError(response, 503, 'service_unavailable', 'Schedule management is unavailable.')
    return
  }
  if (route.kind === 'collection') {
    const parsedBody = await readBodyOrSendError(request, response, timeoutMs, 'object')
    if (!parsedBody.ok) return
    if (!manageAllowed()) {
      sendError(response, 403, 'manage_schedules_disabled', 'Schedule management is disabled.')
      return
    }
    try {
      const input = parseDto(AutomationApiScheduleCreateBodySchema, parsedBody.body)
      const summary = await manager.create(route.projectId, input, guard)
      sendJson(response, 201, { ok: true, schedule: summary })
    } catch (error: unknown) {
      if (error instanceof AutomationApiScheduleError) sendManageError(response, error)
      else sendParsedBodyError(response)
    }
    return
  }
  if (route.kind === 'item' && request.method === 'PATCH') {
    const parsedBody = await readBodyOrSendError(request, response, timeoutMs, 'object')
    if (!parsedBody.ok) return
    if (!manageAllowed()) {
      sendError(response, 403, 'manage_schedules_disabled', 'Schedule management is disabled.')
      return
    }
    try {
      const input = parseDto(AutomationApiScheduleUpdateBodySchema, parsedBody.body)
      const summary = await manager.update(route.projectId, route.scheduleId, input, guard)
      sendJson(response, 200, { ok: true, schedule: summary })
    } catch (error: unknown) {
      if (error instanceof AutomationApiScheduleError) sendManageError(response, error)
      else sendParsedBodyError(response)
    }
    return
  }
  if (route.kind === 'item' && request.method === 'DELETE') {
    const parsedBody = await readBodyOrSendError(request, response, timeoutMs, 'empty')
    if (!parsedBody.ok) return
    if (!manageAllowed()) {
      sendError(response, 403, 'manage_schedules_disabled', 'Schedule management is disabled.')
      return
    }
    try {
      const deleted = await manager.delete(route.projectId, route.scheduleId, guard)
      sendJson(response, 200, { ok: true, deleted })
    } catch (error: unknown) {
      sendManageError(response, error)
    }
    return
  }
  if (route.kind === 'action') {
    const parsedBody = await readBodyOrSendError(request, response, timeoutMs, 'empty')
    if (!parsedBody.ok) return
    if (!manageAllowed()) {
      sendError(response, 403, 'manage_schedules_disabled', 'Schedule management is disabled.')
      return
    }
    try {
      const summary = route.action === 'pause' ? await manager.pause(route.projectId, route.scheduleId, guard) : await manager.resume(route.projectId, route.scheduleId, guard)
      sendJson(response, 200, { ok: true, schedule: summary })
    } catch (error: unknown) {
      sendManageError(response, error)
    }
    return
  }
  sendError(response, 405, 'method_not_allowed', 'Method not allowed.')
}

const closeBinding = async (binding: ServerBinding | undefined): Promise<void> => {
  if (!binding) return
  binding.ready = false
  if (!binding.server.listening) return
  await new Promise<void>((resolve): void => {
    try {
      binding.server.close((): void => resolve())
      binding.server.closeAllConnections?.()
    } catch {
      resolve()
    }
  })
}

const listenOnLoopback = (
  port: number,
  token: string,
  schedules: () => Schedules | undefined,
  manage: () => AutomationApiScheduleManager | undefined,
  manageAllowed: () => boolean,
  timeoutMs: number,
  now: () => number,
): Promise<ServerBinding> =>
  new Promise<ServerBinding>((resolve, reject) => {
    const binding: ServerBinding = {
      server: undefined as unknown as Server,
      port,
      token,
      ready: false,
      rate: new Map(),
    }
    // Give the explicit body timer room to send a sanitized 408 before Node's socket request timeout fires.
    const server = createServer({ requestTimeout: timeoutMs + 1000, headersTimeout: timeoutMs }, (request, response): void => {
      void handleRequest(request, response, binding, schedules, manage, manageAllowed, timeoutMs, now).catch((): void => {
        sendError(response, 500, 'internal_error', 'Automation API request failed.')
      })
    })
    binding.server = server
    let settled = false
    const onError = (): void => {
      if (settled) return
      settled = true
      server.removeListener('error', onError)
      try {
        server.close()
      } catch {
        /* Listener never completed. */
      }
      reject(new LocalOperationError('自动化 API 无法监听 127.0.0.1 端口（可能已被占用或不可用）。'))
    }
    server.once('error', onError)
    server.listen(port, AUTOMATION_API_HOST, (): void => {
      if (settled) {
        server.close()
        return
      }
      settled = true
      server.removeListener('error', onError)
      server.on('error', (): void => {})
      server.unref()
      const address = server.address() as AddressInfo | null
      if (!address || typeof address === 'string') {
        try {
          server.close()
        } catch {
          /* Ignore failed listener cleanup. */
        }
        reject(new LocalOperationError('自动化 API 无法监听 127.0.0.1 端口（可能已被占用或不可用）。'))
        return
      }
      binding.port = address.port
      resolve(binding)
    })
  })

export interface AutomationApi {
  view: (input: LocalScopeInput) => AutomationApiView
  save: (input: LocalInput<'saveAutomationApi'>) => Promise<AutomationApiSaveResult>
  activate: () => Promise<void>
  resume: () => Promise<void>
  suspend: () => Promise<void>
  protectedStorage: () => boolean
  drain: () => Promise<void>
  recover: () => Promise<void>
  close: () => Promise<void>
}

/** Create one profile-owned automation HTTP API service over the durable settings/token store. */
export const createAutomationApi = (input: {
  storage: AutomationApiStorage
  guard: (scope: LocalScopeInput) => void
  schedules: () => Schedules | undefined
  manage?: (() => AutomationApiScheduleManager | undefined) | undefined
  requestTimeoutMs?: number | undefined
  now?: (() => number) | undefined
}): AutomationApi => {
  const { storage } = input
  const timeoutMs = Math.max(1, input.requestTimeoutMs ?? AUTOMATION_API_REQUEST_TIMEOUT_MS)
  const now = input.now ?? Date.now
  const manageAllowed = (): boolean => {
    const settings = storage.state().settings
    return settings.enabled && settings.manageSchedules
  }
  const operations = createSerialQueue()
  let active: ServerBinding | undefined
  let suspended = false
  let closed = false

  const view = (scopeInput: LocalScopeInput): AutomationApiView => {
    input.guard(scopeInput)
    const state = storage.state()
    const token = storage.token()
    const boundPort = active !== undefined && active.ready && active.server.listening ? active.port : null
    return {
      revision: state.revision,
      enabled: state.settings.enabled,
      port: state.settings.port,
      manageSchedules: state.settings.manageSchedules,
      running: boundPort !== null,
      boundPort,
      tokenConfigured: token !== null,
      tokenHint: token !== null ? (state.tokenHint ?? automationApiTokenHint(token)) : null,
    }
  }

  const stopActive = async (): Promise<void> => {
    const previous = active
    active = undefined
    await closeBinding(previous)
  }

  const startFromState = async (): Promise<void> => {
    const state = storage.state()
    const token = storage.token()
    if (active) {
      if (state.settings.enabled && token && active.port === state.settings.port) {
        active.ready = true
        return
      }
      await stopActive()
    }
    if (!state.settings.enabled || !token) return
    const binding = await listenOnLoopback(state.settings.port, token, input.schedules, input.manage ?? (() => undefined), manageAllowed, timeoutMs, now)
    binding.ready = true
    active = binding
  }

  const saveNow = async (rawInput: LocalInput<'saveAutomationApi'>): Promise<AutomationApiSaveResult> => {
    if (closed) throw new LocalOperationError('自动化 API 已关闭。')
    const rawSettings = (rawInput as unknown as { settings?: unknown }).settings
    const normalizedInput =
      rawSettings && typeof rawSettings === 'object' && !Array.isArray(rawSettings) && !('manageSchedules' in rawSettings)
        ? { ...rawInput, settings: { ...(rawSettings as Record<string, unknown>), manageSchedules: false } }
        : rawInput
    const parsed = parseDto(AutomationApiSaveInput, normalizedInput)
    input.guard(rawInput)
    const settings: AutomationApiSettings = parseDto(AutomationApiSettingsSchema, parsed.settings)
    const current = storage.state()
    if (current.revision !== parsed.expectedRevision) throw new LocalOperationError('自动化 API 设置已变化，请刷新后重新确认。')
    const rotate = parsed.rotateToken === true
    const currentToken = storage.token()
    let nextToken: string | null = currentToken
    let tokenUpdate: AutomationApiTokenUpdate | undefined
    let returnedToken: string | undefined
    if (!settings.enabled) {
      if (rotate) {
        nextToken = generateToken()
        returnedToken = nextToken
        tokenUpdate = { value: nextToken, persistence: storage.protectedStorage ? 'protected' : 'memory' }
      } else {
        nextToken = null
        tokenUpdate = { value: null, persistence: 'memory' }
      }
    } else if (rotate || !currentToken) {
      nextToken = generateToken()
      returnedToken = nextToken
      tokenUpdate = { value: nextToken, persistence: storage.protectedStorage ? 'protected' : 'memory' }
    }
    const prepared = tokenUpdate?.value
      ? await storage.prepareToken(tokenUpdate.value).catch((): never => {
          throw new LocalOperationError('自动化 API 令牌无法使用系统受保护存储加密，设置未保存。')
        })
      : undefined
    const nextState = {
      ...current,
      settings,
      tokenEncrypted: tokenUpdate ? (prepared?.tokenEncrypted ?? null) : current.tokenEncrypted,
      tokenHint: nextToken !== null ? (prepared?.tokenHint ?? automationApiTokenHint(nextToken)) : null,
    }
    let candidate: ServerBinding | undefined
    const wantsRunning = !suspended && settings.enabled && nextToken !== null
    const reuseActive = wantsRunning && active !== undefined && active.port === settings.port
    if (wantsRunning && !reuseActive) {
      candidate = await listenOnLoopback(settings.port, nextToken!, input.schedules, input.manage ?? (() => undefined), manageAllowed, timeoutMs, now)
    }
    try {
      await storage.commit(parsed.expectedRevision, () => input.guard(rawInput), nextState, tokenUpdate)
    } catch (error: unknown) {
      await closeBinding(candidate)
      if (error instanceof RevisionConflict) throw new LocalOperationError('自动化 API 设置已变化，请刷新后重新确认。')
      throw error
    }
    if (!settings.enabled) {
      await stopActive()
    } else if (candidate) {
      const previous = active
      candidate.ready = true
      active = candidate
      await closeBinding(previous)
    } else if (reuseActive && active) {
      if (active.token !== nextToken!) {
        active.token = nextToken!
        active.rate.clear()
      }
    } else if (!wantsRunning) {
      await stopActive()
    }
    return { view: view({ scopeId: rawInput.scopeId, generation: rawInput.generation }), ...(returnedToken ? { token: returnedToken } : {}) }
  }

  const resumeNow = async (): Promise<void> => {
    if (closed) throw new LocalOperationError('自动化 API 已关闭。')
    suspended = false
    await startFromState()
  }

  return {
    view,
    save: (rawInput) => operations.run(() => saveNow(rawInput)),
    activate: () => operations.run(() => resumeNow()),
    resume: () => operations.run(() => resumeNow()),
    suspend: (): Promise<void> =>
      operations.run(async (): Promise<void> => {
        suspended = true
        await stopActive()
      }),
    protectedStorage: (): boolean => storage.protectedStorage,
    drain: (): Promise<void> => operations.run(() => storage.drain()),
    recover: (): Promise<void> =>
      operations.run(async (): Promise<void> => {
        suspended = true
        await stopActive()
        await storage.recover()
      }),
    close: (): Promise<void> =>
      operations.run(async (): Promise<void> => {
        if (closed) return
        closed = true
        suspended = true
        await stopActive()
        await storage.close()
      }),
  }
}

/** Stable canonical binding for guarded drift checks over settings and live service state. */
export const automationApiBinding = (view: AutomationApiView): string =>
  canonicalJson({
    revision: view.revision,
    settings: { enabled: view.enabled, port: view.port, manageSchedules: view.manageSchedules },
    tokenConfigured: view.tokenConfigured,
    tokenHint: view.tokenHint,
    running: view.running,
    boundPort: view.boundPort,
  })
