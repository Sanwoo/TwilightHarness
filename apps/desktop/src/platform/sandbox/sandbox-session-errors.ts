/**
 * Module: platform/sandbox/sandbox-session-errors
 * Responsibility: produce sanitized, stable sandbox availability errors shared by session host and manager.
 * Boundary: error formatting only; paths and raw host output are never exposed to callers.
 */
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'

export const SANDBOX_FAILURE_MESSAGE = 'Sandbox session host failed; restricted process was cancelled'

export const sanitizeDetail = (message: string): string =>
  message
    .replace(/\s+/gu, ' ')
    .replace(/(?:[A-Za-z]:\\|\/)(?:[^\s"'`]+)/gu, '[path]')
    .trim()
    .slice(0, 400)

export const unavailable = (detail: string): ToolExecutionError =>
  new ToolExecutionError('SANDBOX_UNAVAILABLE', `Sandbox runtime is unavailable; restricted execution was refused${detail ? `: ${sanitizeDetail(detail)}` : ''}`)
