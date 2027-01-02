import { Type, type Static } from 'typebox'

export const NETWORK_ALLOWLIST_MAX_ITEMS = 100
export const NETWORK_ALLOWLIST_MAX_LENGTH = 253

/** Bounded domain allowlist stored by main; entries are validated and normalized before use. */
export const NetworkAllowlistSchema = Type.Array(Type.String({ minLength: 1, maxLength: NETWORK_ALLOWLIST_MAX_LENGTH }), {
  maxItems: NETWORK_ALLOWLIST_MAX_ITEMS,
})
export type NetworkAllowlist = Static<typeof NetworkAllowlistSchema>

const invalid = (): never => {
  throw new Error('Invalid network allowlist')
}

const HOST_LABEL = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/i

const parsePort = (value: string): number | undefined => {
  if (!/^[1-9]\d{0,4}$/.test(value)) return undefined
  const port = Number(value)
  return port >= 1 && port <= 65535 ? port : undefined
}

const isValidIpv4 = (value: string): boolean => {
  const parts = value.split('.')
  return parts.length === 4 && parts.every((part): boolean => /^(?:0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)
}

const isValidIpv6 = (value: string): boolean => {
  if (!value.includes(':') || !/^[0-9a-f:.]+$/i.test(value)) return false
  let normalized = value
  if (value.includes('.')) {
    const separator = value.lastIndexOf(':')
    if (separator < 0 || !isValidIpv4(value.slice(separator + 1))) return false
    // An embedded IPv4 suffix occupies the final two 16-bit groups.
    normalized = `${value.slice(0, separator)}:0:0`
  }
  const halves = normalized.split('::')
  if (halves.length > 2) return false
  const groups = [...(halves[0] ? halves[0].split(':') : []), ...(halves[1] ? halves[1].split(':') : [])]
  if (groups.some((group): boolean => group.length === 0 || group.length > 4 || !/^[0-9a-f]+$/i.test(group))) return false
  return halves.length === 2 ? groups.length < 8 : groups.length === 8
}

/** Mirrors srt's host validation: regular hosts need a dot (localhost excepted), wildcards need two labels. */
const isValidHost = (host: string): boolean => {
  if (host.length === 0 || host.length > NETWORK_ALLOWLIST_MAX_LENGTH) return false
  if (isValidIpv4(host)) return true
  if (host.includes(':')) return false
  if (host === 'localhost') return true
  if (host.startsWith('.') || host.endsWith('.') || !host.includes('.')) return false
  const labels = host.split('.')
  if (labels.length === 4 && labels.every((label): boolean => /^\d+$/.test(label)) && !isValidIpv4(host)) return false
  return labels.every((label): boolean => label.length <= 63 && HOST_LABEL.test(label))
}

const hasControlOrWhitespace = (value: string): boolean => {
  for (const char of value) {
    const code = char.codePointAt(0)!
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) return true
  }
  return false
}

const parseEntry = (raw: string): string => {
  const value = raw.trim().toLowerCase()
  if (value.length === 0 || value.length > NETWORK_ALLOWLIST_MAX_LENGTH) invalid()
  if (hasControlOrWhitespace(value)) invalid()
  if (/[\\/?#@%]/.test(value) || value.includes('://')) invalid()
  if (value.startsWith('[')) {
    const match = /^\[([^\]]+)\](?::([^:]*))?$/.exec(value)
    if (!match || !isValidIpv6(match[1]!) || (match[2] !== undefined && parsePort(match[2]) === undefined)) invalid()
    return value
  }
  // Unbracketed multi-colon entries are ambiguous IPv6 literals rejected by srt.
  if ((value.match(/:/g)?.length ?? 0) > 1) invalid()
  let host = value
  let port = ''
  const separator = value.lastIndexOf(':')
  if (separator !== -1) {
    const portNumber = parsePort(value.slice(separator + 1))
    if (portNumber === undefined) invalid()
    host = value.slice(0, separator)
    port = `:${portNumber}`
  }
  if (host.startsWith('*.')) {
    const rest = host.slice(2)
    if (!rest || rest.includes('*') || !rest.includes('.') || !isValidHost(rest)) invalid()
    return `*.${rest}${port}`
  }
  if (host.includes('*') || !isValidHost(host)) invalid()
  return `${host}${port}`
}

/** Validate, trim, lowercase and dedupe a network allowlist while preserving first-seen order. */
export const normalizeNetworkAllowlist = (value: unknown): string[] => {
  if (!Array.isArray(value) || value.length > NETWORK_ALLOWLIST_MAX_ITEMS) invalid()
  const unique = new Set<string>()
  for (const entry of value as unknown[]) {
    if (typeof entry !== 'string') return invalid()
    unique.add(parseEntry(entry))
  }
  return [...unique]
}

/** A session/task override replaces the project list when present; otherwise the project list applies. */
export const effectiveNetworkAllowlist = (project: readonly string[], override?: readonly string[]): string[] => normalizeNetworkAllowlist(override !== undefined ? override : project)

/** Expansion means at least one normalized entry in next is not in previous. */
export const isNetworkAllowlistExpansion = (previous: readonly string[], next: readonly string[]): boolean => {
  const before = new Set(normalizeNetworkAllowlist(previous))
  return normalizeNetworkAllowlist(next).some((entry): boolean => !before.has(entry))
}
