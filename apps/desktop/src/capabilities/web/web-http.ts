import { readBoundedBody } from './bounded-body.ts'
import { type WebFetchResult, webDefaults } from '@workspace/shared/capabilities'
import type { Response } from 'undici'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import type { WebFetchProvider } from './web-providers.ts'

const redirectStatuses = [301, 302, 303, 307, 308]

/** Fixed DSH transport hygiene also applies to every redirect target. Loopback is permitted. */
const webFetchUrl = (input: string): URL => {
  if (input.length > 2048) throw new ToolExecutionError('WEB_INVALID_URL', '网页 URL 超过 2048 字符。')
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new ToolExecutionError('WEB_INVALID_URL', '网页 URL 无效。')
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new ToolExecutionError('WEB_INVALID_URL', '网页抓取仅支持 HTTP(S)。')
  if (url.username || url.password) throw new ToolExecutionError('WEB_BLOCKED_URL', '网页 URL 不允许嵌入凭据。')
  return url
}

/** One deadline covers headers, redirects and streamed body reads, and is disposed on settlement. */
export const withWebDeadline = async <T>(signal: AbortSignal, timeoutMs: number, kind: 'SEARCH' | 'FETCH', run: (signal: AbortSignal) => Promise<T>): Promise<T> => {
  const timeout = new AbortController()
  const combined = AbortSignal.any([signal, timeout.signal])
  const timer = setTimeout(() => timeout.abort(), timeoutMs)
  try {
    combined.throwIfAborted()
    return await run(combined)
  } catch (error: unknown) {
    if (signal.aborted) throw new ToolExecutionError('WEB_ABORTED', '网页请求已取消。')
    if (timeout.signal.aborted) throw new ToolExecutionError(`WEB_${kind}_TIMEOUT`, '网页请求超时。')
    if (error instanceof ToolExecutionError) throw error
    // Raw transport/provider errors can include request headers; expose a fixed diagnostic only.
    throw new ToolExecutionError('WEB_PROVIDER_ERROR', '网页网络请求失败，请检查连接或独立搜索端点配置。')
  } finally {
    clearTimeout(timer)
  }
}

/** Bound actual decompressed transport bytes; retain a prefix only when the caller permits it. */
export const readWebBody = async (response: Response, limit: number, truncate: boolean): Promise<{ bytes: Buffer; truncated: boolean }> => {
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw new ToolExecutionError('WEB_FETCH_TOO_LARGE', `响应声明的正文超过 ${limit} 字节上限。`)
  }
  if (!response.body) return { bytes: Buffer.alloc(0), truncated: false }
  const reader = response.body.getReader()
  try {
    return await readBoundedBody(reader, limit, truncate ? 'truncate' : () => new ToolExecutionError('WEB_FETCH_TOO_LARGE', `响应正文超过 ${limit} 字节上限。`))
  } finally {
    // A broken stream can reject cancellation; its original failure remains authoritative.
    await reader.cancel().catch((): void => {})
    reader.releaseLock()
  }
}

export interface HttpFetchLimits {
  maxResponseBytes: number
  maxBodyChars: number
  timeoutMs: number
  maxRedirects: number
}

const webMimeKind = (mime: string): 'html' | 'text' | undefined =>
  mime === 'text/html' || mime === 'application/xhtml+xml'
    ? 'html'
    : mime.startsWith('text/') || ['application/json', 'application/xml'].includes(mime) || mime.endsWith('+json') || mime.endsWith('+xml')
      ? 'text'
      : undefined

const resolveWebRedirect = async (response: Response, current: URL, redirects: string[], limits: HttpFetchLimits): Promise<URL | undefined> => {
  if (!redirectStatuses.includes(response.status)) return undefined
  await response.body?.cancel()
  if (redirects.length >= limits.maxRedirects) throw new ToolExecutionError('WEB_REDIRECT_BLOCKED', `重定向超过 ${limits.maxRedirects} 跳上限。`)
  const location = response.headers.get('location')
  if (!location) throw new ToolExecutionError('WEB_PROVIDER_ERROR', `HTTP ${response.status} 缺少重定向地址。`)
  let target: URL
  try {
    target = new URL(location, current)
  } catch {
    throw new ToolExecutionError('WEB_INVALID_URL', '重定向地址无效。')
  }
  target = webFetchUrl(target.href)
  if (target.origin !== current.origin) throw new ToolExecutionError('WEB_REDIRECT_BLOCKED', `未跟随跨来源重定向至 ${target.origin}；需要时对目标 URL 单独抓取。`)
  redirects.push(target.href)
  return target
}

const webContentKind = async (response: Response, contentType: string): Promise<'html' | 'text'> => {
  const mime = contentType.split(';')[0]!.trim().toLowerCase()
  const kind = webMimeKind(mime)
  if (!kind) {
    await response.body?.cancel()
    throw new ToolExecutionError('WEB_UNSUPPORTED_CONTENT_TYPE', `HTTP ${response.status} 返回不支持的正文类型。`)
  }
  return kind
}

const webDecoder = async (response: Response, contentType: string): Promise<TextDecoder> => {
  const charset = /;\s*charset\s*=\s*"?([^";]+)"?/i.exec(contentType)?.[1]?.trim().toLowerCase() ?? 'utf-8'
  try {
    return new TextDecoder(charset)
  } catch {
    const utf8 = charset.split(/[\s,]+/).some((label): boolean => {
      try {
        return new TextDecoder(label).encoding === 'utf-8'
      } catch {
        return false
      }
    })
    if (!utf8) {
      await response.body?.cancel()
      throw new ToolExecutionError('WEB_UNSUPPORTED_CONTENT_TYPE', '响应声明了不支持的字符编码。')
    }
    return new TextDecoder('utf-8', { fatal: true })
  }
}

const decodeWebResponse = async (response: Response, contentType: string, limits: HttpFetchLimits): Promise<{ kind: 'html' | 'text'; content: string; truncated: boolean; bytes: number }> => {
  const kind = await webContentKind(response, contentType)
  const decoder = await webDecoder(response, contentType)
  const read = await readWebBody(response, limits.maxResponseBytes, true)
  let content: string
  try {
    content = decoder.decode(read.bytes, { stream: read.truncated })
  } catch {
    throw new ToolExecutionError('WEB_UNSUPPORTED_CONTENT_TYPE', '响应正文与声明的 UTF-8 字符编码不符。')
  }
  return { kind, content, truncated: read.truncated || content.length > limits.maxBodyChars, bytes: read.bytes.length }
}

const fetchWebResult = async (limits: HttpFetchLimits, requestedUrl: string, signal: AbortSignal): Promise<WebFetchResult> => {
  const startedAt = Date.now()
  let current = webFetchUrl(requestedUrl)
  const redirects: string[] = []
  const { fetch } = await import('undici')
  while (true) {
    signal.throwIfAborted()
    const response = await fetch(current, {
      method: 'GET',
      redirect: 'manual',
      signal,
      headers: { 'user-agent': 'TwilightHarness/0.0.1', accept: 'text/html,application/xhtml+xml,text/*;q=0.9,application/json;q=0.8' },
    })
    const next = await resolveWebRedirect(response, current, redirects, limits)
    if (next) {
      current = next
      continue
    }
    const contentType = response.headers.get('content-type') ?? ''
    const read = await decodeWebResponse(response, contentType, limits)
    return {
      kind: 'fetch',
      provider: 'http',
      requestedUrl,
      url: current.href,
      statusCode: response.status,
      contentType,
      body: { kind: read.kind, content: read.content.slice(0, limits.maxBodyChars) },
      truncated: read.truncated,
      bytes: read.bytes,
      redirects,
      elapsedMs: Date.now() - startedAt,
    }
  }
}

const fetchWebPage = (limits: HttpFetchLimits, requestedUrl: string, signal: AbortSignal): Promise<WebFetchResult> =>
  withWebDeadline(signal, limits.timeoutMs, 'FETCH', (deadlineSignal) => fetchWebResult(limits, requestedUrl, deadlineSignal))

/** Anonymous GETs through undici; never forward cookies, authorization or redirect-provided headers. */
export const createHttpFetchProvider = (limits: HttpFetchLimits = webDefaults): WebFetchProvider => ({
  id: 'http',
  fetch: (requestedUrl, signal) => fetchWebPage(limits, requestedUrl, signal),
})
