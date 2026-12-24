/**
 * Module: capabilities/web/opencode/responses
 * Responsibility: OpenCode v2.6.6 TypeBox response schemas and provider result parsers.
 * Boundary: copied response validation and mapping behavior from OpenCode (MIT); pure parsing with no network.
 */
import { Type, type Static } from 'typebox'
import { parseDto } from '@workspace/shared/common'
import { WebOptionalTextSchema } from '@workspace/shared/capabilities'

export interface OpenCodeSearchHit {
  url: string
  title?: string
  content?: string
  time: { published?: number }
}

const text = Type.String()
const textContent = Type.Array(Type.Object({ type: Type.Literal('text'), text }))

export const McpToolStatusSchema = Type.Object({
  isError: Type.Optional(Type.Boolean()),
  content: Type.Optional(Type.Array(Type.Object({ text: Type.Optional(Type.String()) }))),
})
export const McpTextOutputSchema = Type.Object({ content: textContent })
const FirecrawlOutputSchema = Type.Object({
  data: Type.Object({
    web: Type.Array(Type.Object({ url: text, title: WebOptionalTextSchema, description: WebOptionalTextSchema })),
  }),
})
export const ParallelOutputSchema = Type.Object({
  content: textContent,
  structuredContent: Type.Object({
    results: Type.Array(Type.Object({ url: text, title: WebOptionalTextSchema, publish_date: WebOptionalTextSchema, excerpts: Type.Array(text) })),
  }),
})
export const PerplexityOutputSchema = Type.Object({
  results: Type.Array(Type.Object({ title: text, url: text, snippet: text, date: WebOptionalTextSchema })),
})
export const TavilyOutputSchema = Type.Object({
  results: Type.Array(Type.Object({ title: text, url: text, content: text })),
})
const TinyFishOutputSchema = Type.Object({
  results: Type.Array(Type.Object({ url: text, title: text, snippet: text })),
})

const publishedTime = (value: string | null | undefined): { published?: number } => {
  const published = value ? Date.parse(value) : undefined
  return published !== undefined && Number.isFinite(published) ? { published } : {}
}

export const parseExaResults = (value: string): OpenCodeSearchHit[] =>
  value.split(/\n\n---\n\n/).flatMap((block): OpenCodeSearchHit[] => {
    const url = block.match(/^URL:\s*(.+)$/m)?.[1]?.trim()
    if (!url) return []
    const title = block.match(/^Title:\s*(.+)$/m)?.[1]?.trim()
    const publishedText = block.match(/^Published:\s*(.+)$/m)?.[1]?.trim()
    const published = publishedText && publishedText !== 'N/A' ? Date.parse(publishedText) : undefined
    const content = block.match(/^(?:Highlights|Text):\s*\n?([\s\S]*)$/m)?.[1]?.trim()
    return [
      {
        url,
        ...(title && title !== 'N/A' ? { title } : {}),
        ...(content ? { content } : {}),
        time: { ...(published !== undefined && Number.isFinite(published) ? { published } : {}) },
      },
    ]
  })

export const parseFirecrawlResponse = (value: string): OpenCodeSearchHit[] => {
  const parsed = parseDto(FirecrawlOutputSchema, JSON.parse(value) as unknown)
  return parsed.data.web.map((item) => ({
    url: item.url,
    ...(item.title ? { title: item.title } : {}),
    ...(item.description ? { content: item.description } : {}),
    time: {},
  }))
}

export const parseParallelResponse = (parsed: Static<typeof ParallelOutputSchema>): OpenCodeSearchHit[] =>
  parsed.structuredContent.results.map((item) => ({
    url: item.url,
    ...(item.title ? { title: item.title } : {}),
    ...(item.excerpts.length ? { content: item.excerpts.join('\n\n') } : {}),
    time: publishedTime(item.publish_date),
  }))

export const parsePerplexityResponse = (parsed: Static<typeof PerplexityOutputSchema>): OpenCodeSearchHit[] =>
  parsed.results.map((item) => ({
    url: item.url,
    title: item.title,
    ...(item.snippet ? { content: item.snippet } : {}),
    time: publishedTime(item.date),
  }))

export const parseTavilyResponse = (parsed: Static<typeof TavilyOutputSchema>): OpenCodeSearchHit[] =>
  parsed.results.map((item) => ({
    url: item.url,
    title: item.title,
    ...(item.content ? { content: item.content } : {}),
    time: {},
  }))

export const parseTinyFishResponse = (value: string): OpenCodeSearchHit[] => {
  const parsed = parseDto(TinyFishOutputSchema, JSON.parse(value) as unknown)
  return parsed.results.map((item) => ({
    url: item.url,
    title: item.title,
    ...(item.snippet ? { content: item.snippet } : {}),
    time: {},
  }))
}
