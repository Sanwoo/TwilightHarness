/**
 * Module: capabilities/native/native-service-state
 * Responsibility: native session lifecycle, catalog and status helpers.
 * Boundary: process injection only; Electron/auth policy stays in app.
 */
import { type NativeApps, type NativeSessionView, type NativeStatus, NativeAppsSchema } from '@workspace/shared/capabilities'
import { createSerialQueue, parseDto } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import { createNativeRuntime, nativeHelperDirectory, nativeHelperSupport } from './native-runtime.ts'
import { osSchema, runningSchema, selectedSchema, type Selection, type Session } from './native-contracts.ts'

/** Options injected into the native service profile host. */
export interface NativeServiceOptions {
  directory: string
  processes: ProcessHost
  changed: () => void
}

/** Live mutable state shared by native service operations and bindings. */
export interface NativeServiceState {
  options: NativeServiceOptions
  queue: ReturnType<typeof createSerialQueue>
  sessions: Map<string, Session>
  closed: boolean
  emptyView: () => NativeSessionView
  session: (id: string) => Promise<Session>
  select: (owner: Session, selector: string, signal: AbortSignal) => Promise<Selection>
  invalidate: (owner: Session) => Promise<void>
  status: () => Promise<NativeStatus>
  discover: (query?: string) => Promise<NativeApps>
}

const invalidateNativeSession = (state: NativeServiceState, owner: Session): Promise<void> => {
  owner.abort.abort(new Error('原生操作已取消；请重新选择并观察。'))
  owner.selections.clear()
  owner.observations.clear()
  owner.screenshots.clear()
  owner.view = state.emptyView()
  state.sessions.delete(owner.id)
  state.options.changed()
  return owner.runtime.close()
}

const getNativeSession = async (state: NativeServiceState, id: string): Promise<Session> => {
  if (state.closed) throw new Error('原生 CUA 已关闭。')
  const old = state.sessions.get(id)
  if (old && !old.abort.signal.aborted && !old.runtime.unavailable()) return old
  if (old) await invalidateNativeSession(state, old)
  if (state.sessions.size >= 32) throw new Error('原生 Session 数量已达上限，请关闭闲置 Session。')
  const value: Session = {
    id,
    runtime: createNativeRuntime(state.options.processes, state.options.directory),
    abort: new AbortController(),
    selections: new Map(),
    observations: new Map(),
    screenshots: new Map(),
    view: state.emptyView(),
  }
  state.sessions.set(id, value)
  return value
}

const selectNativeApp = async (state: NativeServiceState, owner: Session, selector: string, signal: AbortSignal): Promise<Selection> => {
  const raw = parseDto(selectedSchema, await owner.runtime.request('getApp', { selector }, signal))
  return {
    value: { selectionId: randomUUID(), identity: raw.authorization, pid: raw.pid, ...(raw.bundleId ? { bundleId: raw.bundleId } : {}) },
    appHandle: raw.appHandle,
    session: owner,
  }
}

const nativeServiceStatus = async (state: NativeServiceState): Promise<NativeStatus> => {
  const support = await nativeHelperSupport()
  const base: NativeStatus = {
    ...support,
    platform: `${process.platform}-${process.arch}`,
    helper: nativeHelperDirectory,
    signing: 'development-adhoc',
    os: { accessibility: false, screenRecording: false },
  }
  if (support.phase !== 'ready' || state.closed) return base
  try {
    const owner = await getNativeSession(state, 'catalog')
    const value = parseDto(osSchema, await owner.runtime.request('permissionStatus', {}, owner.abort.signal))
    return { ...base, os: { accessibility: value.accessibility, screenRecording: value.screenRecording } }
  } catch (error: unknown) {
    return { ...base, phase: 'failed', message: error instanceof Error ? error.message.slice(0, 2000) : '原生权限检查失败。' }
  }
}

const discoverNativeApps = async (state: NativeServiceState, query?: string): Promise<NativeApps> => {
  const owner = await getNativeSession(state, 'catalog')
  if (query) return parseDto(NativeAppsSchema, await owner.runtime.request('findApps', { query, maxAppMatches: 20 }, owner.abort.signal))
  return parseDto(runningSchema, await owner.runtime.request('listApps', {}, owner.abort.signal)).map((app) => ({
    id: app.bundleId ?? String(app.pid),
    displayName: app.name,
    pid: app.pid,
    isRunning: true,
  }))
}

/** Create the live native service state and bind all operation helpers to it. */
export const createNativeServiceState = (options: NativeServiceOptions): NativeServiceState => {
  const state: NativeServiceState = {
    options,
    queue: createSerialQueue(),
    sessions: new Map(),
    closed: false,
    emptyView: () => ({ selection: null, appHandle: null, observation: null, lastResult: null, error: null }),
    session: (id) => getNativeSession(state, id),
    select: (owner, selector, signal) => selectNativeApp(state, owner, selector, signal),
    invalidate: (owner) => invalidateNativeSession(state, owner),
    status: () => nativeServiceStatus(state),
    discover: (query) => discoverNativeApps(state, query),
  }
  return state
}
