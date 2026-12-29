/**
 * Module: capabilities/process/scheduled-process-error
 * Responsibility: bounded redaction shared by scheduled command and script runners.
 * Boundary: fixed-size safe error text only; never exposes credentials, headers, URLs queries or paths.
 */
const MAX_ERROR_CHARS = 500

/** Redact paths, credentials, bearer/authorization values and query parameters, then bound length. */
export const sanitizeScheduledProcessError = (error: unknown, fallback: string): string => {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const cleaned = raw.replace(/\s+/gu, ' ').trim()
  if (!cleaned) return fallback
  const redacted = cleaned
    .replace(/(?:[A-Za-z]:[\\/]|\/(?!\/))[^\s)'",;]*/gu, '[path]')
    .replace(/(["']?(?:authorization|proxy-authorization|x-api-key|api-key|password|passwd)["']?\s*[:=]\s*["']?)(?:(?:Bearer|Basic|Digest|Token)\s+)?[^\s"',;}\]]+/giu, '$1[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/giu, 'Bearer [redacted]')
    .replace(/([?&][^=&\s]*(?:key|token|secret|passwo?rd|auth|signature|sig)[^=&\s]*=)[^&#\s]+/giu, '$1[redacted]')
    .replace(/(["']?[A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD)[A-Za-z0-9_]*["']?\s*[:=]\s*["']?)[^\s"',;}\]]+/giu, '$1[redacted]')
  return redacted.length <= MAX_ERROR_CHARS ? redacted : `${redacted.slice(0, MAX_ERROR_CHARS - 1)}…`
}
