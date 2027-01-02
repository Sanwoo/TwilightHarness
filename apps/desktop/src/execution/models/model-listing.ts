import { readBoundedBody } from '../../capabilities/web/bounded-body.ts'
import type { Static } from 'typebox'
import { modelListingModelsMax, type CatalogModel, type ModelProvider } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'
import { listingProvider } from './model-listing-catalogs.ts'
import { ListingSchema, normalizeListedRow, type ListedRow } from './model-listing-schema.ts'
import { resolveListingReasoning } from './model-listing-reasoning.ts'

/** Explicitly public model listing/configuration error; safe to surface across the model IPC boundary. */
export class ModelPublicError extends LocalOperationError {
  readonly modelPublic = true
}

export interface ListingSettings {
  id?: string
  api: ModelProvider['api']
  baseURL: string
  key: string
  maxAgeMs: number
}

export const modelEndpoint = (value: string): URL => {
  const url = new URL(value)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new ModelPublicError('模型 Base URL 必须是无凭据和查询参数的 HTTP(S) 地址。')
  return url
}

const listingAbortError = (signal: AbortSignal, cause: unknown): ModelPublicError =>
  (signal.reason as { name?: unknown } | undefined)?.name === 'TimeoutError' ? new ModelPublicError('获取模型列表超时，请重试。', { cause }) : new ModelPublicError('获取模型列表已取消。', { cause })

const recordValue = (value: unknown): Record<string, unknown> | undefined => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined)

const capacity = (...candidates: readonly unknown[]): number | undefined => candidates.find((value): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0)

const rowId = (row: ListedRow): string | undefined => {
  const id = typeof row.id === 'string' ? row.id.trim() : ''
  if (id && id.length <= 160) return id
  const fallback = typeof row.name === 'string' ? row.name.trim().replace(/^models\//, '') : ''
  if (fallback) return fallback.slice(0, 160)
  return id ? id.slice(0, 160) : undefined
}

const firstText = (...values: readonly (string | null | undefined)[]): string | undefined => {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return undefined
}

const rowDisplayName = (row: ListedRow, id: string): string => (firstText(row.display_name, row.displayName, row.id ? row.name : undefined) ?? id).slice(0, 160)

const normalizedInput = (value: unknown): ('text' | 'image')[] => {
  if (Array.isArray(value)) {
    return value.some((entry) => {
      if (typeof entry !== 'string') return false
      const normalized = entry.trim().toLowerCase()
      return normalized === 'image' || normalized.startsWith('image/')
    })
      ? ['text', 'image']
      : ['text']
  }
  if (typeof value === 'string') {
    const inputPart = value.split('->')[0] ?? value
    const hasImage = inputPart
      .split(/[^a-z0-9/]+/i)
      .filter(Boolean)
      .some((token) => token.toLowerCase() === 'image' || token.toLowerCase().startsWith('image/'))
    return hasImage ? ['text', 'image'] : ['text']
  }
  return ['text']
}

const rowInputSource = (row: ListedRow): unknown => {
  const architecture = recordValue(row.architecture)
  const candidates = [row.input_modalities, recordValue(row.modalities)?.input, architecture?.input_modalities, architecture?.modality, row.modality]
  return candidates.find((value) => value !== undefined && value !== null && !(Array.isArray(value) && value.length === 0))
}

const catalogModel = (settings: ListingSettings, provider: ReturnType<typeof listingProvider>, row: ListedRow, id: string): CatalogModel => {
  const limit = recordValue(row.limit)
  const reasoning = resolveListingReasoning(provider, row, id, settings.api)
  return {
    id,
    name: rowDisplayName(row, id),
    contextWindow:
      capacity(row.context_window, row.context_length, row.max_input_tokens, row.inputTokenLimit, row.max_context_length, row.max_context_window_tokens, limit?.context, limit?.input) ?? 128000,
    maxTokens: capacity(row.max_output_tokens, row.max_tokens, row.outputTokenLimit, limit?.output) ?? 8192,
    input: normalizedInput(rowInputSource(row)),
    reasoning: reasoning.reasoning,
    ...(reasoning.capability ? { reasoningCapability: reasoning.capability } : {}),
    ...(row.badge ? { badge: row.badge } : {}),
  }
}

const fetchListing = async (url: string, headers: Record<string, string>, signal: AbortSignal): Promise<Response> => {
  try {
    return await fetch(url, { headers, redirect: 'error', signal })
  } catch (error: unknown) {
    if (signal.aborted) throw listingAbortError(signal, error)
    throw new ModelPublicError('无法连接模型接口，请检查 Base URL 或网络。', { cause: error })
  }
}

const readListingBody = async (response: Response, signal: AbortSignal): Promise<Buffer> => {
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new ModelPublicError(`获取模型目录失败（HTTP ${response.status}），请检查接口或 Key 后重试。`)
  }
  const reader = response.body.getReader()
  try {
    return (await readBoundedBody(reader, 1024 * 1024, () => new ModelPublicError('模型列表超过读取限额。'))).bytes
  } catch (error: unknown) {
    if (error instanceof ModelPublicError) throw error
    if (signal.aborted) throw listingAbortError(signal, error)
    throw new ModelPublicError('读取模型列表响应失败，请检查网络后重试。', { cause: error })
  } finally {
    await reader.cancel().catch((): void => {})
    reader.releaseLock()
  }
}

const invalidListing = (cause?: unknown): ModelPublicError => new ModelPublicError('模型接口返回的数据格式无效。', cause === undefined ? {} : { cause })

const parseListingBody = (bytes: Buffer): ListedRow[] => {
  let listing: Static<typeof ListingSchema>
  try {
    listing = parseDto(ListingSchema, JSON.parse(bytes.toString('utf8')) as unknown)
  } catch (error: unknown) {
    throw invalidListing(error)
  }
  const data = listing.data
  const models = listing.models
  if (data === undefined && models === undefined) throw invalidListing()
  const rawRows = [...(data ?? []), ...(models ?? [])]
  if (rawRows.length === 0 || rawRows.length > modelListingModelsMax) throw invalidListing()
  const rows = rawRows.flatMap((rawRow) => {
    const row = normalizeListedRow(rawRow)
    return row ? [row] : []
  })
  if (rows.length === 0) throw invalidListing()
  return rows
}

/** Only the three existing adapters have known listing paths; metadata never changes the adapter. */
export const loadModelListing = async (settings: ListingSettings, signal: AbortSignal): Promise<CatalogModel[]> => {
  const base = modelEndpoint(settings.baseURL).href.replace(/\/$/, '')
  const anthropic = settings.api === 'anthropic-messages'
  const url = `${base}${anthropic && !base.endsWith('/v1') ? '/v1' : ''}/models`
  const headers: Record<string, string> = anthropic
    ? { 'anthropic-version': '2023-06-01', ...(settings.key ? { 'x-api-key': settings.key } : {}) }
    : settings.key
      ? { authorization: `Bearer ${settings.key}` }
      : {}
  const response = await fetchListing(url, headers, signal)
  const rows = parseListingBody(await readListingBody(response, signal))
  const provider = listingProvider(settings)
  const models = [
    ...new Map(
      rows.flatMap((row) => {
        const id = rowId(row)
        return id ? [[id, catalogModel(settings, provider, row, id)] as [string, CatalogModel]] : []
      }),
    ).values(),
  ]
  if (models.length === 0) throw invalidListing()
  return models
}
