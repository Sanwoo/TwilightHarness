import type { ModelFailure } from '@workspace/shared/tasks'

/** Capture HTTP metadata before Pi reduces an SDK error to a message string. */
export const providerRetryAfter = (headers: Headers, now = Date.now()): number | undefined => {
  const milliseconds = headers.get('retry-after-ms')
  const value = headers.get('retry-after')?.trim()
  const delay =
    milliseconds !== null && milliseconds.trim() !== '' && Number.isFinite(Number(milliseconds))
      ? Number(milliseconds)
      : !value
        ? NaN
        : /^\d+(?:\.\d+)?$/.test(value)
          ? Number(value) * 1000
          : /^[A-Za-z]{3},/.test(value)
            ? Date.parse(value) - now
            : NaN
  return Number.isFinite(delay) && delay > 0 ? delay : undefined
}

/**
 * Normalize at the provider boundary; unknown/protocol failures are not transient by default.
 * HTTP can end normally while the provider stream is missing its terminal event.
 */
export const providerFailure = (message: string, status?: number, providerRetryAfterMs?: number): ModelFailure => {
  const classify = (): ModelFailure['code'] => {
    if (/context[_ ](?:length[_ ]exceeded|overflow)|maximum context|prompt is too long|too many tokens/i.test(message)) return 'CONTEXT_OVERFLOW'
    if (status === 401 || status === 403) return 'AUTH'
    if (status === 429) return 'RATE_LIMIT'
    if (status === 408) return 'TIMEOUT'
    if (status !== undefined && status >= 500) return 'SERVER'
    if (status !== undefined && status >= 400) return 'INVALID_REQUEST'
    if (/timeout|timed out/i.test(message)) return 'TIMEOUT'
    if (/stream ended (?:before|without)\b|fetch failed|connection|socket|network_error|network error|terminated|ECONN|ENOTFOUND|EAI_AGAIN/i.test(message)) return 'TRANSPORT'
    if (/no content|empty response/i.test(message)) return 'EMPTY_RESPONSE'
    return 'UNKNOWN'
  }
  return {
    code: classify(),
    message: message.slice(0, 2000),
    ...(status === undefined ? {} : { status }),
    ...(providerRetryAfterMs === undefined ? {} : { providerRetryAfterMs }),
  }
}
