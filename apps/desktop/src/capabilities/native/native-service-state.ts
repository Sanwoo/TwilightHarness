/**
 * Module: capabilities/native/native-service-state
 * Responsibility: profile-local native permissions state, session lifecycle, catalog and status helpers.
 * Boundary: persistence and process injection only; Electron/auth policy stays in app.
 */
import { type NativeApps, type NativeIdentity, type NativePermissions, type NativeSessionView, type NativeStatus, NativeAppsSchema } from '@workspace/shared/capabilities'
import { createSerialQueue, parseDto, snapshotJsonValue } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import type { DurableStore } from '../../storage/durable-store.ts'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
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
  store: DurableStore<NativePermissions>
  queue: ReturnType<typeof createSerialQueue>
  sessions: Map<string, Session>
  candidates: Map<string, Selection>
  blocked: Set<string>
  closed: boolean
  permissionFailure: boolean
  emptyView: () => NativeSessionView
  session: (id: string) => Promise<Session>
  allowed: (selection: Selection) => boolean
  save: (identity: NativeIdentity, update: (previous: NativePermissions['applications'][string]) => NativePermissions['applications'][string]) => Promise<NativePermissions>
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
  state.candidates.forEach((selection, key): void => {
    if (selection.session === owner) state.candidates.delete(key)
  })
  state.sessions.delete(owner.id)
  state.options.changed()
  return owner.runtime.close()
}

const getNativeSession = async (state: NativeServiceState, id: string): Promise<Session> => {
  if (state.closed) throw new Error('原生 CUA 已关闭。')
  if (state.permissionFailure) throw new ToolExecutionError('NATIVE_PERMISSION_STORAGE_FAILED', '应用许可保存失败，原生访问已冻结。请修复本机存储，重启应用后核对已保存许可。')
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

const nativeSelectionAllowed = (state: NativeServiceState, selection: Selection): boolean => {
  const saved = state.store.select((current) => current.applications[selection.value.identity.id])
  return (
    !state.blocked.has(selection.value.identity.id) &&
    !state.permissionFailure &&
    !selection.session.abort.signal.aborted &&
    !!saved &&
    saved.revoked === selection.revoked &&
    (saved.always || saved.sessions[selection.session.id] === 'allow')
  )
}

const saveNativePermissions = (
  state: NativeServiceState,
  identity: NativeIdentity,
  update: (previous: NativePermissions['applications'][string]) => NativePermissions['applications'][string],
): Promise<NativePermissions> =>
  state.store
    .commit(
      state.store.revision(),
      (): void => {
        if (state.closed) throw new Error('原生许可已关闭。')
      },
      (saved) => ({
        revision: saved.revision + 1,
        applications: { ...saved.applications, [identity.id]: update(saved.applications[identity.id] ?? { identity, revoked: 0, always: false, sessions: {} }) },
      }),
    )
    .catch(async (error: unknown): Promise<never> => {
      state.permissionFailure = true
      await Promise.all([...state.sessions.values()].map((owner) => invalidateNativeSession(state, owner)))
      throw new ToolExecutionError(
        'NATIVE_PERMISSION_STORAGE_FAILED',
        `应用许可保存失败，已停止原生访问。请修复本机存储，重启应用后核对许可。${error instanceof Error ? error.message : ''}`.slice(0, 2000),
      )
    })

const selectNativeApp = async (state: NativeServiceState, owner: Session, selector: string, signal: AbortSignal): Promise<Selection> => {
  const raw = parseDto(selectedSchema, await owner.runtime.request('getApp', { selector }, signal))
  const selected: Selection = {
    value: { selectionId: randomUUID(), identity: raw.authorization, pid: raw.pid, ...(raw.bundleId ? { bundleId: raw.bundleId } : {}) },
    appHandle: raw.appHandle,
    session: owner,
    revoked: state.store.select((current) => current.applications[raw.authorization.id])?.revoked ?? 0,
  }
  if (state.candidates.size >= 100) state.candidates.delete(state.candidates.keys().next().value!)
  state.candidates.set(selected.value.selectionId, selected)
  return selected
}

const nativeServiceStatus = async (state: NativeServiceState): Promise<NativeStatus> => {
  const support = await nativeHelperSupport()
  const base: NativeStatus = {
    ...support,
    platform: `${process.platform}-${process.arch}`,
    helper: nativeHelperDirectory,
    signing: 'development-adhoc',
    os: { accessibility: false, screenRecording: false, details: {} },
    applications: state.store.select((current) => Object.values(current.applications)),
  }
  if (state.permissionFailure) return { ...base, phase: 'failed', message: '应用许可保存失败，原生访问已冻结。请修复本机存储，重启应用后核对已保存许可。' }
  if (support.phase !== 'ready' || state.closed) return base
  try {
    const owner = await getNativeSession(state, 'catalog')
    const value = parseDto(osSchema, await owner.runtime.request('permissionStatus', {}, owner.abort.signal))
    return { ...base, os: { accessibility: value.accessibility, screenRecording: value.screenRecording, details: snapshotJsonValue(value) } }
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
export const createNativeServiceState = (options: NativeServiceOptions, store: DurableStore<NativePermissions>): NativeServiceState => {
  const state: NativeServiceState = {
    options,
    store,
    queue: createSerialQueue(),
    sessions: new Map(),
    candidates: new Map(),
    blocked: new Set(),
    closed: false,
    permissionFailure: false,
    emptyView: () => ({ selection: null, appHandle: null, observation: null, lastResult: null, error: null }),
    session: (id) => getNativeSession(state, id),
    allowed: (selection) => nativeSelectionAllowed(state, selection),
    save: (identity, update) => saveNativePermissions(state, identity, update),
    select: (owner, selector, signal) => selectNativeApp(state, owner, selector, signal),
    invalidate: (owner) => invalidateNativeSession(state, owner),
    status: () => nativeServiceStatus(state),
    discover: (query) => discoverNativeApps(state, query),
  }
  return state
}
