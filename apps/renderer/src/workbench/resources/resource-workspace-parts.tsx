/**
 * Module: renderer/workbench/resources/resource-workspace-parts
 * Responsibility: present workspace heading, error recovery, resource picker, tabs and retained resource surfaces.
 * Boundary: layout and persistence callbacks stay in the workspace model; this module only renders and forwards intent.
 */
import { type Resource, resourceKey } from '@workspace/shared/resources'
import { Button } from '@workspace/ui/components/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@workspace/ui/components/empty'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@workspace/ui/composites/resizable'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@workspace/ui/components/tabs'
import { ArrowLeft, Rows2, X } from 'lucide-react'
import type { ReactElement, RefObject } from 'react'
import type { GroupImperativeHandle } from '@workspace/ui/composites/resizable'
import { ContentBoundary } from '../../app/content-boundary.tsx'
import { activeChildOpener } from './conversation-navigation.ts'
import { ResourceBody } from './resource-content.tsx'
import { ResourcePicker } from './resource-picker.tsx'
import { changeResourceLayout, loadResourceSession, openResource, resourceViewKey, saveResourceSession } from './resource-state.ts'
import type { ResourceWorkspaceModel } from './resource-workspace-state.ts'

const resourceKindLabel = (resource: Resource): string => {
  if (resource.kind === 'native') return '原生应用'
  if (resource.kind === 'browser') return '浏览器'
  if (resource.kind === 'forge') return 'GitHub PR'
  if (resource.kind === 'file' || resource.kind === 'workspace-file' || resource.kind === 'presented-file') return '文件'
  if (resource.kind === 'file-change') return '变更回执'
  if (resource.kind === 'turn-changes') return resource.file === undefined ? '本轮变化' : '本轮 Diff'
  if (resource.kind === 'plugin') return '模块资源'
  return '子代理'
}

/** Render the workspace surface title, return control and split toggle. */
export const ResourceWorkspaceHeader = ({ model, headingRef }: { model: ResourceWorkspaceModel; headingRef: RefObject<HTMLHeadingElement | null> }): ReactElement => (
  <div className="pane-heading">
    <div className="flex items-center gap-4">
      <Button variant="ghost" size="sm" onClick={model.hide}>
        <ArrowLeft data-icon="inline-start" />
        {activeChildOpener(model.layout) ? '返回主对话' : '返回会话'}
      </Button>
      <h2 ref={headingRef} tabIndex={-1}>
        资源
      </h2>
    </div>
    <div className="flex items-center gap-1">
      <Button
        variant="ghost"
        size="icon"
        aria-label={model.layout.split ? '结束对照' : '上下对照'}
        disabled={!model.ready || model.compact || model.layout.tabs.length < 2}
        aria-pressed={model.layout.split}
        onClick={model.toggleSplit}
      >
        <Rows2 />
      </Button>
    </div>
  </div>
)

/** Render the retained layout persistence failure with its matching retry action. */
export const ResourceWorkspaceError = ({ model }: { model: ResourceWorkspaceModel }): ReactElement | null =>
  !model.error ? null : (
    <div role="alert" className="resource-note text-sm">
      {model.error}
      {!model.ready || !model.saved ? (
        <Button
          variant="outline"
          size="sm"
          onClick={(): void => {
            if (model.ready) saveResourceSession(model.sessionKey)
            else void loadResourceSession(model.scope, true)
          }}
        >
          {model.ready ? '重试保存布局' : '重试读取布局'}
        </Button>
      ) : null}
    </div>
  )

const ResourceTabList = ({ model }: { model: ResourceWorkspaceModel }): ReactElement => (
  <TabsList variant="default" className="resource-tab-list" aria-label="已打开的资源">
    {model.layout.tabs.map((resource): ReactElement => {
      const key = resourceKey(resource)
      return (
        <TabsTrigger
          id={`${model.sessionKey}:${key}`}
          key={key}
          value={key}
          className="resource-tab"
          onKeyDown={(event): void => {
            if (event.key === 'Delete') {
              event.preventDefault()
              model.close(key)
            }
          }}
        >
          {model.catalogByKey.get(key)?.title ?? `${resourceKindLabel(resource)} · ${resource.id.slice(0, 8)}`}
        </TabsTrigger>
      )
    })}
  </TabsList>
)

const ResourceTabActions = ({ model }: { model: ResourceWorkspaceModel }): ReactElement => (
  <div className="resource-tab-actions">
    <Button
      variant="ghost"
      size="sm"
      onClick={(): void => {
        if (model.layout.active) model.close(model.layout.active)
      }}
      aria-label="关闭当前资源"
    >
      关闭标签 <X />
    </Button>
    <span className="text-muted-foreground text-xs">{model.split ? '上下对照 · 点击标签选择资源' : `${model.layout.tabs.length} / 12 个资源`}</span>
  </div>
)

const ResourceTabBody = ({ model, resource, split }: { model: ResourceWorkspaceModel; resource: Resource; split: boolean }): ReactElement => {
  const key = resourceKey(resource)
  const shown = model.compact || !split ? key === model.layout.active : key === model.layout.primary || key === model.layout.secondary
  return (
    <TabsContent
      value={key}
      aria-labelledby={`${model.sessionKey}:${key}`}
      forceMount
      hidden={!shown}
      className="resource-body"
      onScroll={(event): void => model.recordScroll(resource, event, model.visible, shown)}
      style={{ gridRow: split && key === model.layout.secondary ? 3 : 1 }}
      onFocusCapture={(): void => {
        if (model.layout.active !== key) changeResourceLayout(model.sessionKey, { active: key })
      }}
    >
      {model.mountedBodies.includes(resourceViewKey(model.scope, resource)) ? (
        <ContentBoundary>
          <ResourceBody scope={model.scope} resource={resource} sourcePath={model.catalogByKey.get(key)?.presented?.path} visible={model.readingVisible && shown} />
        </ContentBoundary>
      ) : null}
    </TabsContent>
  )
}

const ResourceTabPanels = ({ model, groupRef }: { model: ResourceWorkspaceModel; groupRef: RefObject<GroupImperativeHandle | null> }): ReactElement => (
  <div className="resource-surfaces" style={{ gridTemplateRows: model.split ? `minmax(0, ${model.layout.ratio}fr) 8px minmax(0, ${100 - model.layout.ratio}fr)` : 'minmax(0, 1fr)' }}>
    {/* The shared resizer owns input/keyboard geometry. Bodies keep the same parent when changing panes. */}
    {model.split ? (
      <ResizablePanelGroup
        groupRef={groupRef}
        orientation="vertical"
        className="resource-sizing"
        onLayoutChanged={(next, meta): void => {
          if (meta.isUserInteraction && next.first !== undefined) changeResourceLayout(model.sessionKey, { ratio: Math.min(80, Math.max(20, next.first)) })
        }}
      >
        <ResizablePanel id="first" defaultSize={`${model.layout.ratio}%`} minSize="20%" />
        <ResizableHandle aria-label="调整两个资源高度" className="resource-resizer" />
        <ResizablePanel id="second" defaultSize={`${100 - model.layout.ratio}%`} minSize="20%" />
      </ResizablePanelGroup>
    ) : null}
    {model.layout.tabs.map((resource): ReactElement => (
      <ResourceTabBody key={resourceKey(resource)} model={model} resource={resource} split={model.split} />
    ))}
    {!model.layout.tabs.length ? (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>选择资源</EmptyTitle>
          <EmptyDescription>打开已授权文件或子会话</EmptyDescription>
        </EmptyHeader>
      </Empty>
    ) : null}
  </div>
)

/** Render the ready resource picker, tabs and retained surfaces for one session. */
export const ResourceWorkspaceContent = ({ model, groupRef }: { model: ResourceWorkspaceModel; groupRef: RefObject<GroupImperativeHandle | null> }): ReactElement => (
  <>
    <ResourcePicker scope={model.scope} {...model.catalog} />
    <Tabs
      className="resource-tabs"
      value={model.layout.active ?? ''}
      onValueChange={(key): void => {
        const resource = model.layout.tabs.find((tab): boolean => resourceKey(tab) === key)
        if (resource) openResource(model.scope, resource)
      }}
    >
      {model.layout.tabs.length ? <ResourceTabList model={model} /> : null}
      {model.layout.active ? <ResourceTabActions model={model} /> : null}
      <ResourceTabPanels model={model} groupRef={groupRef} />
    </Tabs>
  </>
)
