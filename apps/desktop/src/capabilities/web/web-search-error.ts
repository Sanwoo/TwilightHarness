/**
 * Module: capabilities/web/web-search-error
 * Responsibility: search failure carrying provider usage and provider identity for tool presentation.
 * Boundary: error type only; no transport or settings access.
 */
import type { WebSearchResult } from '@workspace/shared/capabilities'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'

/** Search failure carrying provider usage when the selected provider reported cost metadata. */
export class WebSearchError extends ToolExecutionError {
  readonly usage: WebSearchResult['usage']
  readonly provider: string | undefined
  constructor(error: unknown, usage: WebSearchResult['usage'], provider?: string) {
    super(error instanceof ToolExecutionError ? error.code : 'WEB_PROVIDER_ERROR', error instanceof ToolExecutionError ? error.message : '网页搜索失败，请检查搜索服务配置。')
    this.usage = usage
    this.provider = provider
  }
}

/** Build the stable cancellation error shared by keyless and own-provider search paths. */
export const abortedWebSearchError = (provider?: string, usage: WebSearchResult['usage'] = []): WebSearchError =>
  new WebSearchError(new ToolExecutionError('WEB_ABORTED', '网页请求已取消。'), usage, provider)
