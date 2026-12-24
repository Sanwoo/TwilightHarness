import type { WebResultView, WebSearchResult } from '@workspace/shared/capabilities'
import { Badge } from '@workspace/ui/components/badge'
import { Disclosure } from '@workspace/ui/composites/disclosure'
import type { ReactElement } from 'react'
import { MarkdownLink } from '../markdown/markdown-navigation.tsx'

/** Result metadata comes from the durable B07 result, including after a Renderer or app restart. */
export const WebResultCard = ({ value }: { value: WebResultView }): ReactElement => {
  const result = value
  if ('error' in result)
    return (
      <section aria-label="网页请求状态" className="flex flex-col gap-2 text-sm">
        <p>
          {result.error.code === 'WEB_ABORTED' ? '请求已取消' : result.error.code.endsWith('_TIMEOUT') ? '请求超时' : '请求失败'} · {result.provider}
        </p>
        {result.requestedUrl ? <MarkdownLink href={result.requestedUrl}>{result.requestedUrl}</MarkdownLink> : <p>{result.queries?.join(' · ')}</p>}
        {result.usage?.length ? <SearchUsage provider={result.provider} usage={result.usage} /> : null}
      </section>
    )
  if (result.kind === 'fetch')
    return (
      <section aria-label="网页抓取结果" className="flex flex-col gap-2 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={result.statusCode >= 200 && result.statusCode < 300 ? 'secondary' : 'destructive'}>HTTP {result.statusCode}</Badge>
          <span>{result.statusCode < 200 || result.statusCode >= 300 ? '错误响应已保存' : result.truncated ? '正文已截断' : '正文已保存'}</span>
        </div>
        <MarkdownLink href={result.url}>{result.url}</MarkdownLink>
        <p className="text-muted-foreground break-words">
          {result.contentType} · {result.bytes.toLocaleString()} 字节 · {result.elapsedMs} ms · {result.redirects.length} 次重定向
        </p>
        <p className="text-muted-foreground">外部内容；未携带浏览器 Cookie。</p>
      </section>
    )
  return (
    <section aria-label="网页搜索来源" className="flex flex-col gap-3 text-sm">
      <p className="font-medium">
        {result.queries.join(' · ')} · {result.sources.length} 条来源
      </p>
      {!result.sources.length ? (
        <p role="status">没有搜索结果，请调整查询。</p>
      ) : (
        <ol className="flex flex-col gap-3">
          {result.sources.map((source) => (
            <li key={source.url} className="flex min-w-0 flex-col gap-1">
              <MarkdownLink href={source.url}>{source.title}</MarkdownLink>
              <p className="text-muted-foreground text-xs break-all">
                {source.url}
                {source.publishedAt ? ` · ${source.publishedAt}` : ''}
              </p>
              <p className="max-h-32 overflow-auto break-words whitespace-pre-wrap">{source.snippet ?? '来源未提供片段，可抓取原文核验。'}</p>
            </li>
          ))}
        </ol>
      )}
      {result.truncated ? <p>来源列表已截断，请缩小查询范围。</p> : null}
      <SearchUsage provider={result.provider} usage={result.usage} />
    </section>
  )
}

const SearchUsage = ({ provider, usage }: { provider: string; usage: WebSearchResult['usage'] }): ReactElement => (
  <Disclosure className="text-muted-foreground text-xs" summary={`搜索请求用量 · ${provider}`}>
    {usage.map((request, index) => (
      <p key={index} className="mt-1 break-words">
        {request.model} · 输入 {request.inputTokens ?? '未知'} / 输出 {request.outputTokens ?? '未知'} Token · 搜索 {request.searches ?? '未知'} 次
      </p>
    ))}
  </Disclosure>
)
