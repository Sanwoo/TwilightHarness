/**
 * Module: capabilities/native/agent-desktop-state
 * Responsibility: per-helper application targets, window identity mapping and snapshot observations.
 * Boundary: in-memory helper state supporting the existing JSONL native protocol.
 */
import { randomUUID } from 'node:crypto'
import type { JsonValue } from '@workspace/shared/common'
import type { NativeIdentity } from '@workspace/shared/capabilities'
import { AgentDesktopError, runAgentDesktop } from './agent-desktop-cli.ts'

export interface NativeWindow {
  windowId: number
  pid: number
  appName: string
  title: string
  bounds: { x: number; y: number; width: number; height: number }
  isOnScreen: boolean
  onCurrentSpace: boolean | null
}

export interface Target {
  name: string
  pid: number | null
  bundleId?: string
  executablePath?: string
  appPath?: string
  authorization: NativeIdentity
}

export interface Observation {
  snapshotId: string
  appHandle: string
  windowId: number | null
  elements: JsonValue[]
  refs: string[]
}

export interface HelperState {
  binary: string
  session: string
  targets: Map<string, Target>
  windowsByNumber: Map<number, string>
  windowsByAdId: Map<string, number>
  observations: Map<string, Observation>
  lastObservation: Map<string, Observation>
  focusedWindow: Map<string, number | null>
}

export const createHelperState = (binary: string, session: string): HelperState => ({
  binary,
  session,
  targets: new Map(),
  windowsByNumber: new Map(),
  windowsByAdId: new Map(),
  observations: new Map(),
  lastObservation: new Map(),
  focusedWindow: new Map(),
})

export const record = (value: unknown): Record<string, unknown> => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {})

export const actionResult = (): JsonValue => ({ dispatched: true, verified: false })

export const requireTarget = (state: HelperState, appHandle: string): Target => {
  const target = state.targets.get(appHandle)
  if (!target) throw new AgentDesktopError('STALE_APP', 'Application handle expired; call getApp again')
  return target
}

const parseWindowNumber = (id: string): number | undefined => {
  const digits = /^w-(\d+)$/u.exec(id)?.[1]
  const value = digits === undefined ? Number.NaN : Number(digits)
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

export const toNativeWindow = (raw: Record<string, unknown>, state: HelperState): NativeWindow | undefined => {
  const id = typeof raw['id'] === 'string' ? raw['id'] : ''
  const windowId = parseWindowNumber(id)
  const pid = Number(raw['pid'])
  const bounds = record(raw['bounds'])
  if (windowId === undefined || !Number.isInteger(pid) || pid <= 0) return undefined
  state.windowsByNumber.set(windowId, id)
  state.windowsByAdId.set(id, windowId)
  return {
    windowId,
    pid,
    appName: typeof raw['app_name'] === 'string' ? raw['app_name'] : '',
    title: typeof raw['title'] === 'string' ? raw['title'] : '',
    bounds: {
      x: Number(bounds['x'] ?? 0),
      y: Number(bounds['y'] ?? 0),
      width: Math.max(0, Number(bounds['width'] ?? 0)),
      height: Math.max(0, Number(bounds['height'] ?? 0)),
    },
    isOnScreen: raw['visible'] !== false,
    onCurrentSpace: null,
  }
}

/** Fetch the target process's windows and refresh numeric/ad window id mappings. */
export const fetchWindows = async (state: HelperState, target: Target): Promise<{ windows: NativeWindow[]; focused: number | null }> => {
  if (target.pid === null) return { windows: [], focused: null }
  const data = await runAgentDesktop(state.binary, state.session, ['list-windows'])
  const envelope = record(data)
  const rows = Array.isArray(data) ? data : Array.isArray(envelope['windows']) ? (envelope['windows'] as unknown[]) : []
  const windows: NativeWindow[] = []
  let focused: number | null = null
  for (const raw of rows) {
    const row = record(raw)
    if (Number(row['pid']) !== target.pid) continue
    const window = toNativeWindow(row, state)
    if (!window) continue
    windows.push(window)
    if (row['is_focused'] === true) focused = window.windowId
  }
  return { windows, focused }
}

export const requireAdWindowId = async (state: HelperState, target: Target, windowId: number): Promise<string> => {
  const cached = state.windowsByNumber.get(windowId)
  if (cached) return cached
  const { windows } = await fetchWindows(state, target)
  if (!windows.some((window) => window.windowId === windowId)) throw new AgentDesktopError('WINDOW_CHANGED', 'Window is not available for this application')
  const resolved = state.windowsByNumber.get(windowId)
  if (!resolved) throw new AgentDesktopError('WINDOW_CHANGED', 'Window is not available for this application')
  return resolved
}

export const rememberObservation = (state: HelperState, observation: Observation): void => {
  if (state.observations.size >= 100) state.observations.delete(state.observations.keys().next().value!)
  state.observations.set(observation.snapshotId, observation)
  state.lastObservation.set(observation.appHandle, observation)
}

export const requireObservation = (state: HelperState, appHandle: string, snapshotId: unknown): Observation => {
  if (typeof snapshotId !== 'string') throw new AgentDesktopError('STALE_SNAPSHOT', 'Observation is missing; read fresh getState')
  const observation = state.observations.get(snapshotId)
  if (!observation || observation.appHandle !== appHandle) throw new AgentDesktopError('STALE_SNAPSHOT', 'Snapshot expired; read fresh getState')
  return observation
}

export const newHandle = (): string => randomUUID()
