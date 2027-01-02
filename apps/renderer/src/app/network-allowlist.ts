/**
 * Module: renderer/app/network-allowlist
 * Responsibility: shared parsing and labels for editable network allowlist drafts.
 * Boundary: validates renderer input before IPC; main remains authoritative for persistence and confirmation.
 */
import { normalizeNetworkAllowlist } from '@workspace/shared/tasks'

export type NetworkAllowlistMode = 'inherit' | 'custom'

export const networkAllowlistModeLabels: Record<NetworkAllowlistMode, string> = {
  inherit: '继承项目白名单',
  custom: '自定义白名单',
}

export interface ParsedNetworkAllowlistText {
  allowlist: string[]
  error: string
}

export interface ParsedNetworkAllowlistDraft {
  allowlist?: string[]
  error: string
}

const invalidNetworkAllowlistMessage = '网络白名单格式无效：每行一个域名，支持 *.example.com 和 host:port（最多 100 项）。'

/** Parse newline or comma separated host entries and normalize them through the shared policy rules. */
export const parseNetworkAllowlistText = (text: string): ParsedNetworkAllowlistText => {
  const entries = text
    .split(/[\n,]+/u)
    .map((entry): string => entry.trim())
    .filter((entry): boolean => entry.length > 0)
  try {
    return { allowlist: normalizeNetworkAllowlist(entries), error: '' }
  } catch {
    return { allowlist: [], error: invalidNetworkAllowlistMessage }
  }
}

/** Inherit omits the target/session override; custom always yields an explicit array, including an empty one. */
export const parseNetworkAllowlistDraft = (mode: NetworkAllowlistMode, text: string): ParsedNetworkAllowlistDraft => {
  if (mode === 'inherit') return { error: '' }
  const parsed = parseNetworkAllowlistText(text)
  return parsed.error ? { error: parsed.error } : { allowlist: parsed.allowlist, error: '' }
}
