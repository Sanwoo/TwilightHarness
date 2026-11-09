import { usePageVisible } from '../hooks/background-activity.ts'
import { SessionWorktree } from '../sessions/session-worktree.tsx'
import { useLayoutEffect, useRef, type ReactElement } from 'react'
import { Columns2, Maximize2, Minimize2, X } from 'lucide-react'
import { resourceKey } from '@workspace/contracts'
import { Button } from '@workspace/ui/components/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@workspace/ui/components/tabs'
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription } from '@workspace/ui/components/empty'
import { ResizablePanelGroup, ResizablePanel, ResizableHandle, type GroupImperativeHandle } from '@workspace/ui/components/resizable'
import { ResourcePicker } from './resource-picker.tsx'
import { useResourceCatalog } from './resource-catalog.ts'
import { ResourceBody } from './resource-content.tsx'
import {
  retainResourceViews,
  resourceViewKey,
  saveResourceView,
  changeResourceLayout,
  closedResourceLayout,
  loadResourceSession,
  openResource,
  resourceSessionKey,
  saveResourceSession,
  useResourceState,
  type ResourceSession,
} from './resource-state.ts'
import { useCompactWorkspace } from '../hooks/use-compact-workspace.ts'

/** Keep visited session resources mounted while only the selected session is exposed to focus and accessibility. */
export const ResourceWorkspaces = ({ selected }: { selected: string }): ReactElement => {
  const sessions = useResourceState((state) => state.sessions)
  const mounted = useResourceState((state) => state.mountedSessions)
  const pageVisible = usePageVisible()
  useLayoutEffect(() => retainResourceViews(selected), [selected, sessions])
  return (
    <>
      {Object.entries(sessions)
        .filter(([key]) => key === selected || mounted.includes(key))
        .map(([key, session]): ReactElement => (
          <ResourceWorkspace key={key} session={session} visible={key === selected && pageVisible} />
        ))}
    </>
  )
}

/** Present retained resource bodies on at most two surfaces, using the shared resizer for all geometry changes. */
const ResourceWorkspace = ({ session, visible }: { session: ResourceSession; visible: boolean }): ReactElement => {
  const { scope, layout, ready, error } = session
  const mountedBodies = useResourceState((state) => state.mountedBodies)
  const sessionKey = resourceSessionKey(scope)
  const compact = useCompactWorkspace()
  const split = layout.split && !compact
  const group = useRef<GroupImperativeHandle>(null)
  const catalog = useResourceCatalog(scope, ready && visible && layout.mode !== 'hidden')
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
  const hide = (): void => {
    changeResourceLayout(sessionKey, { mode: 'hidden' })
    document.getElementById('results-trigger')?.focus()
  }
  useLayoutEffect((): void => {
    if (split && visible && layout.mode !== 'hidden') group.current?.setLayout({ first: layout.ratio, second: 100 - layout.ratio })
  }, [split, layout.ratio, layout.mode, visible])
  return (
    <aside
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
        <h2>资源工作区</h2>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            aria-label={layout.split ? '合并资源分栏' : '并排阅读'}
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
            <Columns2 />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="results-expand"
            aria-label={layout.mode === 'maximized' ? '恢复分栏' : '展开资源'}
            aria-pressed={layout.mode === 'maximized'}
            disabled={!ready}
            onClick={(): void => changeResourceLayout(sessionKey, { mode: layout.mode === 'maximized' ? 'normal' : 'maximized' })}
          >
            {layout.mode === 'maximized' ? <Minimize2 /> : <Maximize2 />}
          </Button>
          <Button variant="ghost" size="sm" aria-label="收起资源" onClick={hide}>
            {compact ? '返回对话' : <X />}
          </Button>
        </div>
      </div>
      <SessionWorktree
        scope={{ scopeId: scope.scopeId, generation: scope.generation, projectId: scope.projectId, conversationId: scope.conversationId }}
        visible={visible && layout.mode !== 'hidden'}
      />
      <p className="resource-note text-muted-foreground text-xs">布局仅保存在此电脑</p>
      {error ? (
        <div role="alert" className="resource-note text-sm">
          {error}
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
            <TabsList variant="line" className="resource-tab-list" aria-label="已打开的资源">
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
                    {catalog.items.find((item): boolean => resourceKey(item.resource) === key)?.title ??
                      `${resource.kind === 'native' ? '原生应用' : resource.kind === 'browser' ? '浏览器' : resource.kind === 'forge' ? 'GitHub PR' : resource.kind === 'file' || resource.kind === 'workspace-file' || resource.kind === 'presented-file' ? '文件' : resource.kind === 'file-change' ? '变更回执' : resource.kind === 'turn-changes' ? (resource.file === undefined ? '本轮变化' : '本轮 Diff') : resource.kind === 'plugin' ? '模块资源' : '子代理'} · ${resource.id.slice(0, 8)}`}
                  </TabsTrigger>
                )
              })}
            </TabsList>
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
                <span className="text-muted-foreground text-xs">{split ? '点击标签切换当前栏' : `${layout.tabs.length} / 12 个资源`}</span>
              </div>
            ) : null}
            <div className="resource-surfaces" style={{ gridTemplateColumns: split ? `${layout.ratio}fr 6px ${100 - layout.ratio}fr` : 'minmax(0, 1fr)' }}>
              {/* The shared resizer owns input/keyboard geometry. Bodies keep the same parent when changing panes. */}
              {split ? (
                <ResizablePanelGroup
                  groupRef={group}
                  orientation="horizontal"
                  className="resource-sizing"
                  onLayoutChanged={(next, meta): void => {
                    if (meta.isUserInteraction && next.first !== undefined) changeResourceLayout(sessionKey, { ratio: Math.min(80, Math.max(20, next.first)) })
                  }}
                >
                  <ResizablePanel id="first" defaultSize={`${layout.ratio}%`} minSize="20%" />
                  <ResizableHandle aria-label="调整两个资源宽度" className="resource-resizer" />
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
                    forceMount
                    hidden={!shown}
                    className="resource-body"
                    onScroll={(event): void => {
                      if (event.target === event.currentTarget && visible && shown) saveResourceView(resourceViewKey(scope, resource), { scroll: event.currentTarget.scrollTop })
                    }}
                    style={{ gridColumn: split && key === layout.secondary ? 3 : 1 }}
                    onFocusCapture={(): void => {
                      if (layout.active !== key) changeResourceLayout(sessionKey, { active: key })
                    }}
                  >
                    {mountedBodies.includes(resourceViewKey(scope, resource)) ? (
                      <ResourceBody
                        scope={scope}
                        resource={resource}
                        sourcePath={catalog.items.find((item) => resourceKey(item.resource) === key)?.presented?.path}
                        visible={visible && shown && layout.mode !== 'hidden'}
                      />
                    ) : null}
                  </TabsContent>
                )
              })}
              {!layout.tabs.length ? (
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>打开资源，继续探索</EmptyTitle>
                    <EmptyDescription>选择已授权文件或子会话。</EmptyDescription>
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
    </aside>
  )
}
