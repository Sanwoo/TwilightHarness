/**
 * Module: capabilities/native/agent-desktop-service
 * Responsibility: agent-desktop-backed native read operations for the JSONL helper protocol.
 * Boundary: emits only existing Native DTO shapes over helper JSON responses.
 */
import type { JsonValue } from '@workspace/shared/common'
import { runAgentDesktop } from './agent-desktop-cli.ts'
import { findApps, listRunningApps, resolveAppSelection } from './agent-desktop-apps.ts'
import { normalizeScreenshot, projectSnapshot } from './agent-desktop-actions.ts'
import { createHelperState, fetchWindows, newHandle, record, rememberObservation, requireAdWindowId, requireTarget, type HelperState, type NativeWindow, type Target } from './agent-desktop-state.ts'

export type NativeHelperState = HelperState
export const createNativeHelperState = createHelperState

const permissions = async (state: HelperState): Promise<{ accessibility: boolean; screenRecording: boolean }> => {
  const data = record(await runAgentDesktop(state.binary, state.session, ['permissions']))
  return {
    accessibility: record(data['accessibility'])['state'] === 'granted',
    screenRecording: record(data['screen_recording'])['state'] === 'granted',
  }
}

const osStatus = async (state: HelperState): Promise<JsonValue> =>
  ((status) => ({ accessibility: status.accessibility, screenRecording: status.screenRecording, helper: { pid: process.pid, path: state.binary }, parent: { pid: process.ppid } }))(
    await permissions(state),
  ) as unknown as JsonValue

const selectedResponse = (handle: string, target: Target): JsonValue => ({
  appHandle: handle,
  authorization: target.authorization,
  pid: target.pid,
  ...(target.bundleId ? { bundleId: target.bundleId } : {}),
  name: target.name,
})

const resolveHandle = async (state: NativeHelperState, selector: string): Promise<{ handle: string; target: Target }> => {
  const resolved = await resolveAppSelection(state.binary, state.session, selector)
  const handle = newHandle()
  const target: Target =
    resolved.kind === 'running'
      ? {
          name: resolved.app.name,
          pid: resolved.app.pid,
          ...(resolved.app.bundleId ? { bundleId: resolved.app.bundleId } : {}),
          ...(resolved.identity.executablePath ? { executablePath: resolved.identity.executablePath } : {}),
          authorization: resolved.identity,
        }
      : {
          name: resolved.app.name,
          pid: null,
          ...(resolved.app.bundleId ? { bundleId: resolved.app.bundleId } : {}),
          executablePath: resolved.app.executablePath,
          appPath: resolved.app.path,
          authorization: resolved.identity,
        }
  state.targets.set(handle, target)
  return { handle, target }
}

const runSnapshot = async (state: HelperState, target: Target, windowId: string | undefined, maxDepth: number): Promise<Record<string, unknown>> => {
  const args = ['snapshot', '--app', target.name, '--include-bounds', '--max-depth', String(maxDepth), ...(windowId ? ['--window-id', windowId] : [])]
  return record(await runAgentDesktop(state.binary, state.session, args, { timeoutMs: 30000 }))
}

const snapshotWithFallback = async (
  state: HelperState,
  target: Target,
  requested: number | null,
  before: { windows: NativeWindow[]; focused: number | null },
  maxDepth: number,
): Promise<Record<string, unknown>> => {
  const adWindowId = requested === null ? undefined : await requireAdWindowId(state, target, requested)
  try {
    return await runSnapshot(state, target, adWindowId, maxDepth)
  } catch (error: unknown) {
    if (requested !== null || (error as { code?: string }).code !== 'AMBIGUOUS_TARGET') throw error
    const fallback = before.windows.find((window) => window.windowId === before.focused) ?? before.windows.find((window) => window.isOnScreen) ?? before.windows[0]
    if (!fallback) throw error
    return runSnapshot(state, target, state.windowsByNumber.get(fallback.windowId), maxDepth)
  }
}

const observedFocused = (state: HelperState, data: Record<string, unknown>, before: { windows: NativeWindow[]; focused: number | null }): number | null => {
  const window = record(data['window'])
  const id = typeof window['id'] === 'string' ? state.windowsByAdId.get(window['id']) : undefined
  return before.focused ?? id ?? (before.windows.length === 1 ? before.windows[0]!.windowId : null)
}

const getState = async (state: NativeHelperState, params: Record<string, unknown>): Promise<JsonValue> => {
  const handle = String(params['appHandle'] ?? '')
  const target = requireTarget(state, handle)
  if (target.pid === null) throw Object.assign(new Error('Pending application is not running; launch it first'), { code: 'STALE_APP' })
  const before = await fetchWindows(state, target)
  state.focusedWindow.set(handle, before.focused)
  const requested = params['windowId'] === undefined ? null : Number(params['windowId'])
  const data = await snapshotWithFallback(state, target, requested, before, Number(params['maxDepth'] ?? 25))
  const projection = projectSnapshot(data, { maxElements: Number(params['maxElements'] ?? 2000), maxDepth: Number(params['maxDepth'] ?? 25), details: params['details'] === true })
  if (!projection.snapshotId) throw new Error('agent-desktop snapshot returned no snapshot id')
  const observation = { snapshotId: projection.snapshotId, appHandle: handle, windowId: requested, elements: projection.elements, refs: projection.refs }
  rememberObservation(state, observation)
  return {
    appHandle: handle,
    pid: target.pid,
    windowId: requested,
    focusedWindowId: observedFocused(state, data, before),
    snapshotId: observation.snapshotId,
    tree: projection.tree,
    elements: projection.elements,
    windows: before.windows as unknown as JsonValue,
    truncated: projection.truncated,
  } as unknown as JsonValue
}

const launchApp = async (state: NativeHelperState, params: Record<string, unknown>): Promise<JsonValue> => {
  const handle = String(params['appHandle'] ?? '')
  const target = requireTarget(state, handle)
  if (target.pid !== null) return { appHandle: handle, pid: target.pid, name: target.name, ...(target.bundleId ? { bundleId: target.bundleId } : {}) } as unknown as JsonValue
  const data = record(await runAgentDesktop(state.binary, state.session, ['launch', '--app', target.bundleId ?? target.name, '--timeout', '30000'], { timeoutMs: 35000 }))
  const running = await listRunningApps(state.binary, state.session)
  let pid = Number(data['pid'])
  if (!Number.isInteger(pid) || pid <= 0) pid = running.find((app) => (target.bundleId && app.bundleId === target.bundleId) || app.name === target.name)?.pid ?? 0
  if (!Number.isInteger(pid) || pid <= 0) throw Object.assign(new Error('Application exited during launch'), { code: 'APP_UNAVAILABLE' })
  const launched = running.find((app) => app.pid === pid)
  if (target.bundleId && launched?.bundleId && launched.bundleId !== target.bundleId) throw Object.assign(new Error('Launched application does not match the approved identity'), { code: 'STALE_APP' })
  target.pid = pid
  return { appHandle: handle, pid, name: target.name, ...(target.bundleId ? { bundleId: target.bundleId } : {}) } as unknown as JsonValue
}

const screenshot = async (state: NativeHelperState, params: Record<string, unknown>): Promise<JsonValue> => {
  const target = requireTarget(state, String(params['appHandle'] ?? ''))
  const windowId = Number(params['windowId'])
  const adWindowId = await requireAdWindowId(state, target, windowId)
  const { windows } = await fetchWindows(state, target)
  const window = windows.find((item) => item.windowId === windowId)
  if (!window) throw Object.assign(new Error('Selected window is not available for capture'), { code: 'WINDOW_UNAVAILABLE' })
  const image = normalizeScreenshot(await runAgentDesktop(state.binary, state.session, ['screenshot', '--window-id', adWindowId], { timeoutMs: 20000 }))
  return {
    mimeType: 'image/png',
    data: image.data,
    pixelWidth: image.pixelWidth,
    pixelHeight: image.pixelHeight,
    bounds: window.bounds,
    coordinateSpace: 'window-points',
    windowId,
  } as unknown as JsonValue
}

const actionHandler =
  (method: string) =>
  async (state: NativeHelperState, params: Record<string, unknown>): Promise<JsonValue> =>
    (await import('./agent-desktop-tool-actions.ts')).handleNativeActionMethod(state, method, params)

const methodHandlers: Record<string, (state: NativeHelperState, params: Record<string, unknown>) => Promise<JsonValue>> = {
  getCapabilities: async (state) => ({ platform: 'macos', permissions: await permissions(state), coordinateSpace: 'window-points', browser: false }) as unknown as JsonValue,
  permissionStatus: osStatus,
  requestPermission: async (state) => {
    await runAgentDesktop(state.binary, state.session, ['permissions', '--request'])
    return { requested: true }
  },
  openPermissionSettings: async (state) => {
    await runAgentDesktop(state.binary, state.session, ['permissions', '--guide'])
    return { opened: true }
  },
  listApps: async (state) =>
    (await listRunningApps(state.binary, state.session)).map((app) => ({ pid: app.pid, name: app.name, ...(app.bundleId ? { bundleId: app.bundleId } : {}) })) as unknown as JsonValue,
  findApps: async (state, params) => findApps(state.binary, state.session, String(params['query'] ?? ''), Number(params['maxAppMatches'] ?? 20)) as unknown as JsonValue,
  getApp: async (state, params) => {
    const { handle, target } = await resolveHandle(state, String(params['selector'] ?? ''))
    return selectedResponse(handle, target)
  },
  launchApp,
  listWindows: async (state, params) => {
    const handle = String(params['appHandle'] ?? '')
    const { windows, focused } = await fetchWindows(state, requireTarget(state, handle))
    state.focusedWindow.set(handle, focused)
    return windows as unknown as JsonValue
  },
  getState,
  screenshot,
  click: actionHandler('click'),
  setValue: actionHandler('setValue'),
  performSecondaryAction: actionHandler('performSecondaryAction'),
  typeText: actionHandler('typeText'),
  pressKey: actionHandler('pressKey'),
  scroll: actionHandler('scroll'),
  drag: actionHandler('drag'),
  activate: actionHandler('activate'),
  show: actionHandler('show'),
}

/** Dispatch read, application and action methods over the current helper state. */
export const handleNativeServiceMethod = async (state: NativeHelperState, method: string, params: Record<string, unknown>): Promise<JsonValue> => {
  const handler = methodHandlers[method]
  if (!handler) throw Object.assign(new Error(`Unsupported native method: ${method}`), { code: 'UNSUPPORTED' })
  return handler(state, params)
}
