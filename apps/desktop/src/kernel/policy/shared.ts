/**
 * Module: kernel/policy/shared
 * Responsibility: trusted confirmation contract, untrusted text escaping and shared policy display helpers.
 * Boundary: pure functions and types only.
 */
type TrustedConfirmationKind =
  | 'operation-approval'
  | 'execution-settings'
  | 'local-permissions'
  | 'network-allowlist'
  | 'directory-grant'
  | 'approval-policy'
  | 'native-os-permission'
  | 'external-link'
  | 'forge-action'
  | 'plugin-management'
  | 'plugin-settings'
  | 'mcp-settings'
  | 'mcp-oauth'
  | 'real-model-task'
  | 'real-model-turn'
  | 'real-model-child'
  | 'real-model-answer'
  | 'real-model-wake'
  | 'open-source-file'
  | 'web-settings'
  | 'model-endpoint'
  | 'model-remove'
  | 'model-switch'
  | 'goal-automation'
  | 'schedule-automation'
  | 'automation-api'
  | 'project-removal'
  | 'worktree-removal'

/** Main-owned native confirmation request displayed to the user. */
export interface TrustedConfirmationRequest {
  kind: TrustedConfirmationKind
  title: string
  message: string
  detail: string
  confirmLabel: string
  cancelLabel?: string
}

/** Main-owned confirmation surface. Untrusted renderer content can request it, never satisfy it. */
export interface TrustedConfirmation {
  confirm: (request: TrustedConfirmationRequest, options?: { signal?: AbortSignal }) => Promise<boolean>
}

/** Whether a Unicode code point is a control, bidi or line-separator character that must not pass through plain text. */
export const unsafeControlCode = (code: number): boolean =>
  code < 0x20 ||
  (code >= 0x7f && code <= 0x9f) ||
  code === 0x061c ||
  code === 0x200e ||
  code === 0x200f ||
  code === 0x2028 ||
  code === 0x2029 ||
  (code >= 0x202a && code <= 0x202e) ||
  (code >= 0x2066 && code <= 0x2069)

const escapeUnsafeUnicode = (value: string, allowNewline = false): string =>
  [...value]
    .map((char): string => {
      const code = char.codePointAt(0)!
      return code === 0x0a && allowNewline ? char : unsafeControlCode(code) ? `\\u${code.toString(16).padStart(4, '0')}` : char
    })
    .join('')

/** Keep single-line confirmation fields from forging extra lines or bidi spoofing. */
export const escapedText = (value: string): string => escapeUnsafeUnicode(value.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('\r', '\\r').replaceAll('\t', '\\t'))
/** Serialize untrusted JSON while escaping unsafe Unicode and control characters. */
export const jsonText = (value: unknown, space?: number): string => escapeUnsafeUnicode(JSON.stringify(value, null, space), true)

/** Show only a file or folder name in confirmation text, falling back to the full value when needed. */
export const pathLabel = (value: string): string => {
  const segments = value.split(value.includes('/') ? '/' : '\\').filter((part) => part.length > 0 && part !== '.')
  if (segments.length === 1 && /^[A-Za-z]:$/u.test(segments[0]!)) return escapedText(value)
  const name = segments.at(-1) === '..' ? segments.at(-2) : segments.at(-1)
  return escapedText(name && name !== '.' && name !== '..' ? name : value)
}

/** Per-project file permission flag. */
export interface ProjectPermissions {
  fileAccess: boolean
}

/** Existing grants and files that become readable when file access is re-enabled. */
export interface FileAccessReenableContext {
  activeGrants: readonly string[]
  files: readonly string[]
}

/** Format existing grants and files restored by re-enabling file access. */
export const existingFileAccessLines = (existing?: FileAccessReenableContext): string[] => [
  ...(existing?.activeGrants.length ? [`恢复可读目录：${existing.activeGrants.map(pathLabel).join('、')}`] : []),
  ...(existing?.files.length ? [`恢复可读文件：${existing.files.map(pathLabel).join('、')}`] : []),
]

import type { ModelSummaryRoute } from '@workspace/shared/capabilities'
export type { ModelSummaryRoute } from '@workspace/shared/capabilities'

/** Format a model summary route with escaped untrusted text. */
export const modelSummaryRouteText = (route: ModelSummaryRoute): string =>
  `${escapedText(route.provider)}/${escapedText(route.model)} · ${escapedText(route.baseURL ?? '（未配置端点）')}（${escapedText(route.api ?? '未知协议')}）`
