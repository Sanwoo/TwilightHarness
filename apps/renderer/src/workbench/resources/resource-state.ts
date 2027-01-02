import { type PreviewFormat, type Resource, type ResourceLayout, type ResourceScope, emptyResourceLayout, normalizeResourceLayout, resourceKey, resourceTabLimit } from '@workspace/shared/resources'
import type { ReadingAnchor } from '@workspace/shared/shell'
import type { TaskInput } from '@workspace/shared/tasks'
import { createSerialQueue } from '@workspace/shared/common'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { ipcErrorMessage } from '../../app/ipc-error.ts'
import { desktopClient } from '../../app/clients/resources.ts'

export interface ResourceSession {
  scope: ResourceScope
  layout: ResourceLayout
  ready: boolean
  error: string
  saved: boolean
}
export interface RetainedResourceView {
  text: string
  delivery: 'queue' | 'steer'
  pending: TaskInput<'sendTaskCommand'> | null
  offsets: number[]
  format: PreviewFormat
  scroll: number
  anchor: ReadingAnchor | null
}
type ResourceViewUpdate = Partial<RetainedResourceView> | ((view: RetainedResourceView) => Partial<RetainedResourceView>)
const emptyView: RetainedResourceView = { text: '', delivery: 'queue', pending: null, offsets: [0], format: 'auto', scroll: 0, anchor: null }
interface ResourceState {
  mountedSessions: string[]
  mountedBodies: string[]
  views: Record<string, RetainedResourceView>
  sessions: Record<string, ResourceSession>
}
export const useResourceState = create<ResourceState>()((): ResourceState => ({ sessions: {}, mountedSessions: [], mountedBodies: [], views: {} }))
let epoch = 0
let queue = createSerialQueue()
const loads = new Map<string, Promise<void>>()
export const resourceFailureMessage = (error: unknown, fallback = '资源操作失败，请检查会话授权与存储后重试。'): string => ipcErrorMessage(error, fallback)
/** Identify a live session without allowing previous login generations to share drafts. */
export const resourceSessionKey = (scope: ResourceScope): string => `${scope.scopeId}:${scope.generation}:${scope.projectId}:${scope.conversationId}`
/** Erase all retained resources synchronously when the authenticated scope changes. */
export const clearResources = (): void => {
  epoch++
  queue = createSerialQueue()
  loads.clear()
  useResourceState.setState({ sessions: {}, mountedSessions: [], mountedBodies: [], views: {} })
}
/** Publish one session without replacing unrelated drafts or layout state. */
const update = (key: string, change: Partial<ResourceSession>): void =>
  useResourceState.setState((state): Pick<ResourceState, 'sessions'> => ({ sessions: { ...state.sessions, [key]: { ...state.sessions[key]!, ...change } } }))
/** Hydrate before permitting writes; failed hydration has an explicit retry and never saves defaults. */
export const loadResourceSession = (scope: ResourceScope, retry = false): Promise<void> => {
  const key = resourceSessionKey(scope)
  const existing = useResourceState.getState().sessions[key]
  if (existing && existing.scope.taskId !== scope.taskId) update(key, { scope })
  const loading = loads.get(key)
  if (loading) return loading
  if (existing && !retry) return Promise.resolve()
  const ownedEpoch = epoch
  update(key, { scope, layout: existing?.layout ?? emptyResourceLayout(), ready: false, error: '', saved: true })
  const pending = desktopClient
    .loadResourceLayout(scope)
    .then((result): void => {
      if (epoch !== ownedEpoch) return
      update(key, { layout: result.layout ?? emptyResourceLayout(), ready: true, error: result.repaired ? '已修复失效的布局选中项；资源仍需重新核验。' : '' })
    })
    .catch((error: unknown): void => {
      if (epoch === ownedEpoch) update(key, { error: ipcErrorMessage(error, '资源布局读取失败，未覆盖已保存配置；请重试读取。') })
    })
    .finally((): void => {
      if (loads.get(key) === pending) loads.delete(key)
    })
  loads.set(key, pending)
  return pending
}
/** Serialize layout-only writes; a failed commit stays visibly unsaved and can be retried. */
export const saveResourceSession = (key: string): void => {
  const session = useResourceState.getState().sessions[key]
  if (!session?.ready) return
  const ownedEpoch = epoch
  const candidate = session.layout
  void queue.run(async (): Promise<void> => {
    if (ownedEpoch !== epoch) return
    try {
      await desktopClient.saveResourceLayout({ ...session.scope, layout: candidate })
      if (ownedEpoch === epoch && useResourceState.getState().sessions[key]?.layout === candidate) update(key, { saved: true, error: '' })
    } catch (error: unknown) {
      if (ownedEpoch === epoch) update(key, { error: ipcErrorMessage(error, '资源布局保存失败，当前标签与草稿保留；请重试保存。'), saved: false })
    }
  })
}
/** Apply a bounded layout transition immediately, persisting only its identities and geometry. */
export const changeResourceLayout = (key: string, change: Partial<ResourceLayout>): void => {
  const session = useResourceState.getState().sessions[key]
  if (!session?.ready) return
  const layout = normalizeResourceLayout({ ...session.layout, ...change })
  if (JSON.stringify(layout) === JSON.stringify(session.layout)) return
  update(key, { layout, saved: false })
  saveResourceSession(key)
}
/** Focus an existing resource or add one to the currently focused pane without replacing its editor. */
const openedResourceLayout = (layout: ResourceLayout, resource: Resource): ResourceLayout => {
  const key = resourceKey(resource)
  const exists = layout.tabs.some((tab): boolean => resourceKey(tab) === key)
  if (!exists && layout.tabs.length >= resourceTabLimit) throw new Error(`每个会话最多打开 ${resourceTabLimit} 个资源，请先关闭一个标签。`)
  const visible = key === layout.primary || (layout.split && key === layout.secondary)
  return normalizeResourceLayout({
    ...layout,
    tabs: exists ? layout.tabs : [...layout.tabs, resource],
    active: key,
    mode: layout.mode === 'hidden' ? 'normal' : layout.mode,
    ...(!visible ? (layout.split && layout.active === layout.secondary ? { secondary: key } : { primary: key, secondary: layout.split ? layout.secondary : layout.primary }) : {}),
  })
}
/** The public opening boundary accepts a resource identity, never a component or arbitrary action. */
export type ResourceOpenFailure = { reason: 'layout' | 'limit'; message: string }
export const tryOpenResource = (scope: ResourceScope, resource: Resource): ResourceOpenFailure | null => {
  const key = resourceSessionKey(scope)
  const session = useResourceState.getState().sessions[key]
  if (!session?.ready) return { reason: 'layout', message: session?.error || '资源布局尚未就绪。' }
  try {
    changeResourceLayout(key, openedResourceLayout(session.layout, resource))
    return null
  } catch (error: unknown) {
    return { reason: 'limit', message: resourceFailureMessage(error) }
  }
}

export const openResource = (scope: ResourceScope, resource: Resource): void => {
  const failure = tryOpenResource(scope, resource)
  const key = resourceSessionKey(scope)
  if (failure && useResourceState.getState().sessions[key]) update(key, { error: failure.message })
}
/** Close only after the UI resolves its draft; keep selection within surviving resource identities. */
export const closedResourceLayout = (layout: ResourceLayout, key: string): ResourceLayout => {
  const tabs = layout.tabs.filter((tab): boolean => resourceKey(tab) !== key)
  const primary = layout.primary === key ? (layout.secondary ?? (tabs[0] ? resourceKey(tabs[0]) : null)) : layout.primary
  const secondary = layout.primary === key || layout.secondary === key ? null : layout.secondary
  return normalizeResourceLayout({ ...layout, tabs, primary, secondary, active: layout.active === key ? primary : layout.active })
}

export const resourceViewKey = (scope: ResourceScope, resource: Resource): string => `${resourceSessionKey(scope)}:${resourceKey(resource)}`
export const saveResourceView = (key: string, patch: ResourceViewUpdate): void => {
  useResourceState.setState((state) => {
    if (!Object.keys(state.sessions).some((session) => key.startsWith(`${session}:`))) return state
    const previous = state.views[key] ?? emptyView
    return { views: { ...state.views, [key]: { ...previous, ...(typeof patch === 'function' ? patch(previous) : patch) } } }
  })
}
export const useRetainedResource = <T>(scope: ResourceScope, resource: Resource, select: (view: RetainedResourceView) => T): [T, (patch: ResourceViewUpdate) => void] => {
  const key = resourceViewKey(scope, resource)
  const view = useResourceState(useShallow((state) => select(state.views[key] ?? emptyView)))
  const update = (patch: ResourceViewUpdate): void => saveResourceView(key, patch)
  return [view, update]
}
/** Bound mounted bodies independently from the lightweight draft, layout and reading state. */
export const retainResourceViews = (selected: string): void => {
  useResourceState.setState((state) => {
    const session = state.sessions[selected]
    if (!session) return state
    const mountedSessions = [...state.mountedSessions.filter((key) => key !== selected && state.sessions[key]), selected].slice(-3)
    const visible = session.layout.mode === 'hidden' ? [] : session.layout.split ? [session.layout.primary, session.layout.secondary] : [session.layout.active]
    const shown = session.layout.tabs.filter((resource) => visible.includes(resourceKey(resource))).map((resource) => resourceViewKey(session.scope, resource))
    const eligible = new Set(mountedSessions.flatMap((key) => state.sessions[key]!.layout.tabs.map((resource) => resourceViewKey(state.sessions[key]!.scope, resource))))
    const mountedBodies = [...state.mountedBodies.filter((key) => eligible.has(key) && !shown.includes(key)), ...shown].slice(-6)
    return { mountedSessions, mountedBodies }
  })
}
