/**
 * Module: platform/sandbox/sandbox-session-protocol
 * Responsibility: bounded IPC message shapes between the main sandbox manager and one Sandbox Session Host.
 * Boundary: serializable control messages only; sandbox policy and proxy state stay host-local.
 */
import type { ProcessPolicy } from '@workspace/shared/capabilities'
import type { WindowsBinShell } from '@anthropic-ai/sandbox-runtime'

export interface SandboxSessionInitRequest {
  type: 'init'
  policy: ProcessPolicy
  sessionTempRoot: string
  path: string
  home: string
  builtinReadDenyPaths: string[]
}

export interface SandboxSessionWrapRequest {
  type: 'wrap'
  id: number
  command: string
  binShell: string | WindowsBinShell
  cwd: string
  privateTempDir?: string | undefined
  env?: Record<string, string> | undefined
}

export interface SandboxSessionCleanupRequest {
  type: 'cleanup'
  id: number
}

export interface SandboxSessionShutdownRequest {
  type: 'shutdown'
}

export type SandboxSessionRequest = SandboxSessionInitRequest | SandboxSessionWrapRequest | SandboxSessionCleanupRequest | SandboxSessionShutdownRequest

export type SandboxSessionResponse =
  { type: 'ready' } | { type: 'wrapped'; id: number; argv: string[] } | { type: 'cleaned'; id: number } | { type: 'error'; id: number; message: string } | { type: 'fatal'; message: string }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string')

const isBinShell = (value: unknown): boolean => typeof value === 'string' || (isRecord(value) && typeof value.exe === 'string' && isStringArray(value.args))

const isStringRecord = (value: unknown): value is Record<string, string> => isRecord(value) && Object.values(value).every((item) => typeof item === 'string')

const isInitRequest = (value: Record<string, unknown>): boolean =>
  isRecord(value.policy) && typeof value.sessionTempRoot === 'string' && typeof value.path === 'string' && typeof value.home === 'string' && isStringArray(value.builtinReadDenyPaths)

const isWrapRequest = (value: Record<string, unknown>): boolean =>
  typeof value.id === 'number' &&
  typeof value.command === 'string' &&
  isBinShell(value.binShell) &&
  typeof value.cwd === 'string' &&
  (value.privateTempDir === undefined || typeof value.privateTempDir === 'string') &&
  (value.env === undefined || isStringRecord(value.env))

export const isSandboxSessionRequest = (value: unknown): value is SandboxSessionRequest => {
  if (!isRecord(value)) return false
  if (value.type === 'shutdown') return true
  if (value.type === 'cleanup') return typeof value.id === 'number'
  if (value.type === 'init') return isInitRequest(value)
  if (value.type === 'wrap') return isWrapRequest(value)
  return false
}

export const parseSandboxSessionResponse = (value: unknown): SandboxSessionResponse | undefined => {
  if (!isRecord(value)) return undefined
  if (value.type === 'ready') return { type: 'ready' }
  if (value.type === 'fatal' && typeof value.message === 'string') return { type: 'fatal', message: value.message }
  if (value.type === 'error' && typeof value.id === 'number' && typeof value.message === 'string') return { type: 'error', id: value.id, message: value.message }
  if (value.type === 'wrapped' && typeof value.id === 'number' && isStringArray(value.argv)) return { type: 'wrapped', id: value.id, argv: value.argv }
  if (value.type === 'cleaned' && typeof value.id === 'number') return { type: 'cleaned', id: value.id }
  return undefined
}
