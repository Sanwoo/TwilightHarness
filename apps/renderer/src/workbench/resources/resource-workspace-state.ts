/**
 * Module: renderer/workbench/resources/resource-workspace-state
 * Responsibility: own resource workspace layout geometry, scroll persistence, focus return and catalog projection.
 * Boundary: keeps session resources mounted while only the selected session is exposed to focus and accessibility.
 */
import { type Resource, resourceKey } from '@workspace/shared/resources'
import { useLayoutEffect, useMemo, useRef, type RefObject, type UIEvent } from 'react'
import type { GroupImperativeHandle } from '@workspace/ui/composites/resizable'
import { useCompactWorkspace } from '../../hooks/use-compact-workspace.ts'
import { usePageVisible } from '../../hooks/use-page-visible.ts'
import { useResourceCatalog } from './resource-catalog.ts'
import { returnToConversation } from './conversation-navigation.ts'
import { changeResourceLayout, closedResourceLayout, resourceSessionKey, resourceViewKey, saveResourceView, useResourceState, type ResourceSession } from './resource-state.ts'

type CatalogItem = ReturnType<typeof useResourceCatalog>['items'][number]

/** Workspace state and callbacks consumed by the presentational resource workspace parts. */
export interface ResourceWorkspaceModel {
  scope: ResourceSession['scope']
  sessionKey: string
  layout: ResourceSession['layout']
  ready: boolean
  saved: boolean
  error: string
  readingVisible: boolean
  visible: boolean
  compact: boolean
  split: boolean
  catalog: ReturnType<typeof useResourceCatalog>
  catalogByKey: Map<string, CatalogItem>
  mountedBodies: string[]
  recordScroll: (resource: Resource, event: UIEvent<HTMLDivElement>, visible: boolean, shown: boolean) => void
  close: (key: string) => void
  hide: () => void
  toggleSplit: () => void
}

const toggleSplitLayout = (sessionKey: string, layout: ResourceSession['layout']): void => {
  if (layout.split) changeResourceLayout(sessionKey, { split: false, primary: layout.active, secondary: layout.active === layout.primary ? layout.secondary : layout.primary })
  else {
    const other = layout.secondary ?? layout.tabs.map(resourceKey).find((key): boolean => key !== layout.active)!
    changeResourceLayout(sessionKey, { primary: other, secondary: layout.active, split: true })
  }
}

/** Derive mounted layout state and actions for one resource session under the current visibility state. */
export const useResourceWorkspaceModel = (
  session: ResourceSession,
  visible: boolean,
): { model: ResourceWorkspaceModel; groupRef: RefObject<GroupImperativeHandle | null>; headingRef: RefObject<HTMLHeadingElement | null> } => {
  const { scope, layout, ready, saved, error } = session
  const readingVisible = usePageVisible() && visible && layout.mode !== 'hidden'
  const mountedBodies = useResourceState((state) => state.mountedBodies)
  const sessionKey = resourceSessionKey(scope)
  const compact = useCompactWorkspace()
  const split = layout.split && !compact
  const groupRef = useRef<GroupImperativeHandle | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const scrolls = useRef(new Map<string, number>())
  const frame = useRef<number | undefined>(undefined)
  const flushScrolls = (): void => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current)
    frame.current = undefined
    scrolls.current.forEach((scroll, key) => saveResourceView(key, { scroll }))
    scrolls.current.clear()
  }
  useLayoutEffect(() => flushScrolls, [visible, layout.active, layout.primary, layout.secondary])
  const recordScroll = (resource: Resource, event: UIEvent<HTMLDivElement>, visible: boolean, shown: boolean): void => {
    if (event.target !== event.currentTarget || !visible || !shown) return
    scrolls.current.set(resourceViewKey(scope, resource), event.currentTarget.scrollTop)
    frame.current ??= requestAnimationFrame(flushScrolls)
  }
  const catalog = useResourceCatalog(scope, ready && readingVisible)
  const catalogByKey = useMemo(() => new Map(catalog.items.map((item) => [resourceKey(item.resource), item])), [catalog.items])
  /** Return focus to the active resource trigger, or the resource picker when the final tab closes. */
  const focusActive = (): void => {
    requestAnimationFrame((): void => {
      const active = useResourceState.getState().sessions[sessionKey]?.layout.active
      document.getElementById(active ? `${sessionKey}:${active}` : `resource-${scope.conversationId}`)?.focus()
    })
  }
  /** Remove a resolved tab and then focus a surviving tab. */
  const close = (key: string): void => {
    const current = useResourceState.getState().sessions[sessionKey]?.layout
    if (!current) return // The session may have closed before this event.
    changeResourceLayout(sessionKey, closedResourceLayout(current, key))
    focusActive()
  }
  /** Hide the resource surface without disposing its content or changing its saved split. */
  const hide = (): void => returnToConversation(scope)
  useLayoutEffect((): void => {
    if (split && visible && layout.mode !== 'hidden') groupRef.current?.setLayout({ first: layout.ratio, second: 100 - layout.ratio })
  }, [split, layout.ratio, layout.mode, visible])
  useLayoutEffect((): void => {
    if (visible) headingRef.current?.focus({ preventScroll: true })
  }, [visible])
  const toggleSplit = (): void => toggleSplitLayout(sessionKey, layout)
  return {
    model: { scope, sessionKey, layout, ready, saved, error, readingVisible, visible, compact, split, catalog, catalogByKey, mountedBodies, recordScroll, close, hide, toggleSplit },
    groupRef,
    headingRef,
  }
}
