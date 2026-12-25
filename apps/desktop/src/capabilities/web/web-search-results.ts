/**
 * Module: capabilities/web/web-search-results
 * Responsibility: normalize provider hits and combine per-query results into Twilight WebSearchResult views.
 * Boundary: pure result shaping; no network, credentials or settings access.
 */
import { type WebSearchResult, type WebSource, webDefaults } from '@workspace/shared/capabilities'
import { webLinkUrl } from '@workspace/shared/resources'
import type { OpenCodeSearchHit } from './opencode/providers.ts'

export const addSource = (sources: Map<string, WebSource>, raw: { url: string; title?: string; content?: string; publishedAt?: string }): void => {
  const url = webLinkUrl(raw.url)
  if (!url || url.length > 2048 || sources.has(url)) return
  const snippet = raw.content?.trim().slice(0, 10000)
  const summary = snippet?.replace(/\s+/gu, ' ').trim()
  sources.set(url, {
    url,
    title: (raw.title?.trim() || new URL(url).hostname).slice(0, 1000),
    ...(raw.publishedAt?.trim() ? { publishedAt: raw.publishedAt.trim().slice(0, 200) } : {}),
    ...(snippet ? { snippet } : {}),
    ...(summary ? { summary: summary.length > webDefaults.summaryMaxChars ? `${summary.slice(0, webDefaults.summaryMaxChars - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : summary } : {}),
  })
}

export const openCodeHitToSource = (hit: OpenCodeSearchHit, sources: Map<string, WebSource>): void => {
  const publishedAt = hit.time.published !== undefined ? new Date(hit.time.published).toISOString() : undefined
  addSource(sources, { url: hit.url, ...(hit.title ? { title: hit.title } : {}), ...(hit.content ? { content: hit.content } : {}), ...(publishedAt ? { publishedAt } : {}) })
}

export const openCodeHitsToSources = (hits: readonly OpenCodeSearchHit[]): { sources: WebSource[]; truncated: false } => {
  const sources = new Map<string, WebSource>()
  hits.forEach((hit) => openCodeHitToSource(hit, sources))
  return { sources: [...sources.values()], truncated: false }
}

export const combineSearchValues = (
  values: readonly { sources: WebSource[]; truncated: boolean }[],
  queries: readonly string[],
  provider: string,
  usage: WebSearchResult['usage'],
): WebSearchResult => {
  const ranked = Array.from({ length: webDefaults.maxResults }, (_, rank) => values.flatMap((result) => (result.sources[rank] ? [result.sources[rank]!] : []))).flat()
  const sources = [...new Map(ranked.map((source) => [source.url, source])).values()]
  return {
    kind: 'search',
    provider,
    queries: [...new Set(queries)],
    sources: sources.slice(0, webDefaults.maxResults),
    truncated: sources.length > webDefaults.maxResults || values.some((result) => result.truncated),
    usage,
  }
}
