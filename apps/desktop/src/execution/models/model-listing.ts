import { readBoundedBody } from '../../capabilities/web/bounded-body.ts'
import { Type, type TSchema, type TOptional, type TUnion, type TNull } from 'typebox'
import type { CatalogModel, ModelProvider } from '@workspace/shared'
import { ModelBadgeSchema, ModelDefinitionSchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { LocalOperationError } from '../../storage/local-error.ts'

export interface ListingSettings {
  api: ModelProvider['api']
  baseURL: string
  key: string
  maxAgeMs: number
}

export const modelEndpoint = (value: string): URL => {
  const url = new URL(value)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new LocalOperationError('模型 Base URL 必须是无凭据和查询参数的 HTTP(S) 地址。')
  return url
}

const optional = <T extends TSchema>(schema: T): TOptional<TUnion<[T, TNull]>> => Type.Optional(Type.Union([schema, Type.Null()]))
const text = Type.String({ minLength: 1, maxLength: 160 })
const optionalCapacity = Type.Optional(Type.Unknown())
const ListingSchema = Type.Object(
  {
    data: Type.Array(
      Type.Object(
        {
          id: text,
          name: optional(text),
          display_name: optional(text),
          context_window: optionalCapacity,
          context_length: optionalCapacity,
          max_input_tokens: optionalCapacity,
          max_output_tokens: optionalCapacity,
          max_tokens: optionalCapacity,
          input_modalities: optional(ModelDefinitionSchema.properties.input),
          reasoning: optional(Type.Boolean()),
          badge: optional(ModelBadgeSchema),
        },
        { additionalProperties: true },
      ),
      { maxItems: 10000 },
    ),
  },
  { additionalProperties: true },
)

const capacity = (...candidates: readonly unknown[]): number | undefined => candidates.find((value): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0)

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
  const response = await fetch(url, { headers, redirect: 'error', signal })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new LocalOperationError(`获取模型目录失败（HTTP ${response.status}），请检查接口或 Key 后重试。`)
  }
  const reader = response.body.getReader()
  const body = await readBoundedBody(reader, 1024 * 1024, () => new LocalOperationError('模型列表超过读取限额。')).finally(async (): Promise<void> => {
    await reader.cancel()
    reader.releaseLock()
  })
  const value = parseDto(ListingSchema, JSON.parse(body.bytes.toString('utf8')) as unknown)
  return [
    ...new Map(
      value.data.map((row): [string, CatalogModel] => [
        row.id,
        {
          id: row.id,
          name: row.name ?? row.display_name ?? row.id,
          contextWindow: capacity(row.context_window, row.context_length, row.max_input_tokens) ?? 128000,
          maxTokens: capacity(row.max_output_tokens, row.max_tokens) ?? 8192,
          input: row.input_modalities ?? ['text'],
          reasoning: row.reasoning ?? false,
          ...(row.badge ? { badge: row.badge } : {}),
        },
      ]),
    ).values(),
  ]
}
