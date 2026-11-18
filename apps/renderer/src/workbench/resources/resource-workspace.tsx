import { ContentBoundary } from '../../app/content-boundary.tsx'
import { resourceKey } from '@workspace/shared/resources'
import { Button } from '@workspace/ui/components/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@workspace/ui/components/empty'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup, type GroupImperativeHandle } from '@workspace/ui/components/resizable'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@workspace/ui/components/tabs'
import { ArrowLeft, Rows2, X } from 'lucide-react'
import { useLayoutEffect, useRef, type ReactElement } from 'react'
import { useCompactWorkspace } from '../../hooks/use-compact-workspace.ts'
import { usePageVisible } from '../../hooks/use-page-visible.ts'
import { SessionWorktree } from '../sessions/session-worktree.tsx'
import { useResourceCatalog } from './resource-catalog.ts'
import { ResourceBody } from './resource-content.tsx'
import { activeChildOpener, returnToConversation } from './conversation-navigation.ts'
import { ResourcePicker } from './resource-picker.tsx'
import {
  changeResourceLayout,
  closedResourceLayout,
  loadResourceSession,
  openResource,
  resourceSessionKey,
  resourceViewKey,
  retainResourceViews,
  saveResourceSession,
  saveResourceView,
  useResourceState,
  type ResourceSession,
} from './resource-state.ts'

/** Keep visited session resources mounted while only the selected session is exposed to focus and accessibility. */
export const ResourceWorkspaces = ({ selected, visible }: { selected: string; visible: boolean }): ReactElement => {
  const sessions = useResourceState((state) => state.sessions)
  const mounted = useResourceState((state) => state.mountedSessions)
  useLayoutEffect(() => retainResourceViews(selected), [selected, sessions])
  return (
    <>
      {Object.entries(sessions)
        .filter(([key]) => key === selected || mounted.includes(key))
        .map(([key, session]): ReactElement => (
          <ResourceWorkspace key={key} session={session} visible={visible && key === selected} />
        ))}
    </>
  )
}

/** Present retained resource bodies on at most two surfaces, using the shared resizer for all geometry changes. */
const ResourceWorkspace = ({ session, visible }: { session: ResourceSession; visible: boolean }): ReactElement => {
  const { scope, layout, ready, error } = session
  const readingVisible = usePageVisible() && visible && layout.mode !== 'hidden'
  const mountedBodies = useResourceState((state) => state.mountedBodies)
  const sessionKey = resourceSessionKey(scope)
  const compact = useCompactWorkspace()
  const split = layout.split && !compact
  const group = useRef<GroupImperativeHandle>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const scrolls = useRef(new Map<string, number>())
  const frame = useRef<number | undefined>(undefined)
  const flushScrolls = (): void => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current)
    frame.current = undefined
    scrolls.current.forEach((scroll, key) => saveResourceView(key, { scroll }))
    scrolls.current.clear()
  }
  useLayoutEffect(() => flushScrolls, [visible, layout.active, layout.primary, layout.secondary])
  const catalog = useResourceCatalog(scope, ready && readingVisible)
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
    if (split && visible && layout.mode !== 'hidden') group.current?.setLayout({ first: layout.ratio, second: 100 - layout.ratio })
  }, [split, layout.ratio, layout.mode, visible])
  useLayoutEffect((): void => {
    if (visible) heading.current?.focus({ preventScroll: true })
  }, [visible])
  const catalogByKey = new Map(catalog.items.map((item) => [resourceKey(item.resource), item]))
  return (
    <section
      id={visible ? 'workspace-results' : undefined}
      aria-label="资源区"
      className="results-pane resource-workspace"
      hidden={!visible}
      onKeyDown={(event): void => {
        if (event.key === 'Escape' && !event.defaultPrevented) hide()
        if ((event.ctrlKey || event.metaKey) && event.key === 'w' && layout.active) {
          event.preventDefault()
          close(layout.active)
        }
      }}
    >
      <div className="pane-heading">
        <div className="flex items-center gap-4">
          <Button variant="ghost" size="sm" onClick={hide}>
            <ArrowLeft data-icon="inline-start" />
            {activeChildOpener(layout) ? '返回主对话' : '返回会话'}
          </Button>
          <h2 ref={heading} tabIndex={-1}>
            资源
          </h2>
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            aria-label={layout.split ? '结束对照' : '上下对照'}
            disabled={!ready || compact || layout.tabs.length < 2}
            aria-pressed={layout.split}
            onClick={(): void => {
              if (layout.split) changeResourceLayout(sessionKey, { split: false, primary: layout.active, secondary: layout.active === layout.primary ? layout.secondary : layout.primary })
              else {
                const other = layout.secondary ?? layout.tabs.map(resourceKey).find((key): boolean => key !== layout.active)!
                changeResourceLayout(sessionKey, { primary: other, secondary: layout.active, split: true })
              }
            }}
          >
            <Rows2 />
          </Button>
        </div>
      </div>
      <SessionWorktree scope={{ scopeId: scope.scopeId, generation: scope.generation, projectId: scope.projectId, conversationId: scope.conversationId }} visible={readingVisible} />
      {error ? (
        <div role="alert" className="resource-note text-sm">
          {error}
          {!ready || !session.saved ? (
            <Button
              variant="outline"
              size="sm"
              onClick={(): void => {
                if (ready) saveResourceSession(sessionKey)
                else void loadResourceSession(scope, true)
              }}
            >
              {ready ? '重试保存布局' : '重试读取布局'}
            </Button>
          ) : null}
        </div>
      ) : null}
      {ready ? (
        <>
          <ResourcePicker scope={scope} {...catalog} />
          <Tabs
            className="resource-tabs"
            value={layout.active ?? ''}
            onValueChange={(key): void => {
              const resource = layout.tabs.find((tab): boolean => resourceKey(tab) === key)
              if (resource) openResource(scope, resource)
            }}
          >
            {layout.tabs.length ? (
              <TabsList variant="pill" className="resource-tab-list" aria-label="已打开的资源">
                {layout.tabs.map((resource): ReactElement => {
                  const key = resourceKey(resource)
                  return (
                    <TabsTrigger
                      id={`${sessionKey}:${key}`}
                      key={key}
                      value={key}
                      className="resource-tab"
                      onKeyDown={(event): void => {
                        if (event.key === 'Delete') {
                          event.preventDefault()
                          close(key)
                        }
                      }}
                    >
                      {catalogByKey.get(key)?.title ??
                        `${resource.kind === 'native' ? '原生应用' : resource.kind === 'browser' ? '浏览器' : resource.kind === 'forge' ? 'GitHub PR' : resource.kind === 'file' || resource.kind === 'workspace-file' || resource.kind === 'presented-file' ? '文件' : resource.kind === 'file-change' ? '变更回执' : resource.kind === 'turn-changes' ? (resource.file === undefined ? '本轮变化' : '本轮 Diff') : resource.kind === 'plugin' ? '模块资源' : '子代理'} · ${resource.id.slice(0, 8)}`}
                    </TabsTrigger>
                  )
                })}
              </TabsList>
            ) : null}
            {layout.active ? (
              <div className="resource-tab-actions">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={(): void => {
                    if (layout.active) close(layout.active)
                  }}
                  aria-label="关闭当前资源"
                >
                  关闭标签 <X />
                </Button>
                <span className="text-muted-foreground text-xs">{split ? '上下对照 · 点击标签选择资源' : `${layout.tabs.length} / 12 个资源`}</span>
              </div>
            ) : null}
            <div className="resource-surfaces" style={{ gridTemplateRows: split ? `minmax(0, ${layout.ratio}fr) 8px minmax(0, ${100 - layout.ratio}fr)` : 'minmax(0, 1fr)' }}>
              {/* The shared resizer owns input/keyboard geometry. Bodies keep the same parent when changing panes. */}
              {split ? (
                <ResizablePanelGroup
                  groupRef={group}
                  orientation="vertical"
                  className="resource-sizing"
                  onLayoutChanged={(next, meta): void => {
                    if (meta.isUserInteraction && next.first !== undefined) changeResourceLayout(sessionKey, { ratio: Math.min(80, Math.max(20, next.first)) })
                  }}
                >
                  <ResizablePanel id="first" defaultSize={`${layout.ratio}%`} minSize="20%" />
                  <ResizableHandle aria-label="调整两个资源高度" className="resource-resizer" />
                  <ResizablePanel id="second" defaultSize={`${100 - layout.ratio}%`} minSize="20%" />
                </ResizablePanelGroup>
              ) : null}
              {layout.tabs.map((resource): ReactElement => {
                const key = resourceKey(resource)
                const shown = compact || !split ? key === layout.active : key === layout.primary || key === layout.secondary
                return (
                  <TabsContent
                    key={key}
                    value={key}
                    aria-labelledby={`${sessionKey}:${key}`}
                    forceMount
                    hidden={!shown}
                    className="resource-body"
                    onScroll={(event): void => {
                      if (event.target !== event.currentTarget || !visible || !shown) return
                      scrolls.current.set(resourceViewKey(scope, resource), event.currentTarget.scrollTop)
                      frame.current ??= requestAnimationFrame(flushScrolls)
                    }}
                    style={{ gridRow: split && key === layout.secondary ? 3 : 1 }}
                    onFocusCapture={(): void => {
                      if (layout.active !== key) changeResourceLayout(sessionKey, { active: key })
                    }}
                  >
                    {mountedBodies.includes(resourceViewKey(scope, resource)) ? (
                      <ContentBoundary>
                        <ResourceBody scope={scope} resource={resource} sourcePath={catalogByKey.get(key)?.presented?.path} visible={readingVisible && shown} />
                      </ContentBoundary>
                    ) : null}
                  </TabsContent>
                )
              })}
              {!layout.tabs.length ? (
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>选择资源</EmptyTitle>
                    <EmptyDescription>打开已授权文件或子会话</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : null}
            </div>
          </Tabs>
        </>
      ) : (
        <p role="status" className="resource-note">
          正在恢复会话资源布局…
        </p>
      )}
    </section>
  )
}
