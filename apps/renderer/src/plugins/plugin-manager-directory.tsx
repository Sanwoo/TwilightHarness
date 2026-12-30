/**
 * Module: renderer/plugins/plugin-manager-directory
 * Responsibility: directory toolbar and flat two-column plugin/capability/issue sections.
 * Boundary: renders derived section models and forwards navigation intents; catalog reads/writes stay with the controller.
 */
import type { ReactElement } from 'react'
import { ArrowRight, ChevronDown, ListFilter, Plug, Plus, RotateCw, Search, SlidersHorizontal } from 'lucide-react'
import type { PluginManagerView, PluginRecord } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@workspace/ui/components/dropdown-menu'
import { Input } from '@workspace/ui/components/input'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { cn } from '@workspace/ui/lib/utils'
import { pluginDirectoryFilters, pluginIssueItems, type PluginBuiltinCapability, type PluginDirectoryFilter } from './plugin-manager-model.ts'
import { pluginDirectoryEmptyCopy, pluginDirectorySections, type PluginDirectorySection, type PluginDirectorySectionOptions } from './plugin-manager-directory-data.tsx'
import { PluginDirectoryRow, PluginSectionHeading } from './plugin-manager-parts.tsx'

interface PluginDirectoryProps {
  view: PluginManagerView | null
  activationErrors: Readonly<Record<string, string>>
  filter: PluginDirectoryFilter
  query: string
  alphabetical: boolean
  installedExpanded: boolean
  highlightId: string | null
  refreshing: boolean
  busy: boolean
  loadFailed: boolean
  onQueryChange: (query: string) => void
  onFilterChange: (filter: PluginDirectoryFilter) => void
  onToggleSort: () => void
  onRefresh: () => void
  onToggleInstalled: () => void
  onOpenPlugin: (record: PluginRecord) => void
  onOpenBuiltin: (capability: PluginBuiltinCapability) => void
  onOpenAdd: () => void
  onOpenDiagnostics: () => void
}

const SectionBlock = ({ section, busy, refreshing, onRefresh }: { section: PluginDirectorySection; busy: boolean; refreshing: boolean; onRefresh: () => void }): ReactElement => (
  <section className="plugin-section" aria-label={section.title}>
    <PluginSectionHeading title={section.title} count={section.count}>
      {section.onToggle ? (
        <Button type="button" variant="ghost" size="sm" className="plugin-show-all" onClick={section.onToggle}>
          {section.expanded ? '收起' : '显示全部'}
          {section.expanded ? null : <ArrowRight aria-hidden="true" />}
        </Button>
      ) : null}
      {section.refresh ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="plugin-icon-button plugin-icon-button-sm"
          aria-label="刷新插件"
          title="刷新插件"
          disabled={busy || refreshing}
          onClick={onRefresh}
        >
          <RotateCw className={refreshing ? 'plugin-spin' : ''} aria-hidden="true" />
        </Button>
      ) : null}
    </PluginSectionHeading>
    <div className="plugin-grid">
      {section.entries.map((entry) => (
        <PluginDirectoryRow
          key={entry.key}
          icon={entry.icon}
          title={entry.title}
          description={entry.description}
          meta={entry.meta}
          dot={entry.dot}
          tone={entry.tone}
          highlight={entry.highlight}
          onSelect={entry.onSelect}
        />
      ))}
    </div>
  </section>
)

const AddPluginMenu = ({
  busy,
  refreshing,
  issueCount,
  onOpenAdd,
  onOpenDiagnostics,
  onRefresh,
}: {
  busy: boolean
  refreshing: boolean
  issueCount: number
  onOpenAdd: () => void
  onOpenDiagnostics: () => void
  onRefresh: () => void
}): ReactElement => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button type="button" size="sm" className="plugin-btn plugin-add-button" aria-label="添加插件">
        添加
        <ChevronDown aria-hidden="true" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" sideOffset={6} className="plugin-add-menu">
      <DropdownMenuItem onSelect={onOpenAdd}>
        <Plus aria-hidden="true" />
        从来源安装插件…
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={onOpenDiagnostics}>
        <ListFilter aria-hidden="true" />
        查看问题与诊断
        {issueCount ? <span className="plugin-menu-meta">{issueCount} 项</span> : null}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem disabled={busy || refreshing} onSelect={onRefresh}>
        <RotateCw aria-hidden="true" />
        刷新插件
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
)

const DirectoryToolbar = ({ props, issueCount }: { props: PluginDirectoryProps; issueCount: number }): ReactElement => (
  <div className="plugin-directory-toolbar">
    <div className="plugin-search-field">
      <Search aria-hidden="true" />
      <Input
        id="plugin-directory-search"
        type="search"
        className="plugin-search-input"
        value={props.query}
        onChange={(event) => props.onQueryChange(event.target.value)}
        placeholder="搜索插件、能力或问题…"
        aria-label="搜索插件、能力或问题"
        autoComplete="off"
        spellCheck={false}
      />
    </div>
    <div className="plugin-segmented" role="group" aria-label="筛选">
      {pluginDirectoryFilters.map((item) => (
        <button
          key={item.id}
          type="button"
          className={cn('plugin-seg-btn', props.filter === item.id && 'is-active')}
          aria-pressed={props.filter === item.id}
          onClick={() => props.onFilterChange(item.id)}
        >
          {item.label}
        </button>
      ))}
    </div>
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className={cn('plugin-icon-button plugin-sort-button', props.alphabetical && 'is-active')}
      aria-label="按名称排序"
      title="按名称排序"
      aria-pressed={props.alphabetical}
      onClick={props.onToggleSort}
    >
      <SlidersHorizontal aria-hidden="true" />
    </Button>
    <AddPluginMenu busy={props.busy} refreshing={props.refreshing} issueCount={issueCount} onOpenAdd={props.onOpenAdd} onOpenDiagnostics={props.onOpenDiagnostics} onRefresh={props.onRefresh} />
  </div>
)

const EmptyDirectory = ({
  loading,
  loadFailed,
  busy,
  refreshing,
  filter,
  query,
  onRefresh,
  onOpenAdd,
}: Pick<PluginDirectoryProps, 'loadFailed' | 'busy' | 'refreshing' | 'filter' | 'query' | 'onRefresh' | 'onOpenAdd'> & { loading: boolean }): ReactElement => {
  if (loading)
    return (
      <div role="status" aria-label="正在读取已安装插件…" aria-busy="true" className="plugin-directory-empty">
        <Skeleton className="h-10 w-10 rounded-lg" />
        <Skeleton className="h-5 w-44" />
        <Skeleton className="h-4 w-72 max-w-full" />
        <Button type="button" variant="outline" size="sm" className="plugin-btn plugin-btn-sm" disabled={busy || refreshing} onClick={onRefresh}>
          刷新插件
        </Button>
      </div>
    )
  const copy = loadFailed ? { title: '插件目录暂时不可用', description: '读取插件目录失败，请查看上方错误后重试刷新。' } : pluginDirectoryEmptyCopy(filter, query)
  return (
    <div className="plugin-directory-empty">
      <span className="plugin-empty-glyph">
        <Plug aria-hidden="true" />
      </span>
      <h2>{copy.title}</h2>
      <p>{copy.description}</p>
      {loadFailed ? (
        <Button type="button" variant="outline" size="sm" className="plugin-btn plugin-btn-sm" disabled={busy || refreshing} onClick={onRefresh}>
          刷新插件
        </Button>
      ) : filter === 'all' || filter === 'installed' ? (
        <Button type="button" variant="link" size="sm" className="plugin-empty-action" onClick={onOpenAdd}>
          从来源安装插件…
        </Button>
      ) : null}
    </div>
  )
}

/** Plugin directory workspace view; loading and empty states keep refresh/install actions reachable. */
export const PluginManagerDirectory = (props: PluginDirectoryProps): ReactElement => {
  const { view, activationErrors, query, filter, refreshing, busy, loadFailed } = props
  const issues = pluginIssueItems(activationErrors, view?.operations ?? [])
  const issueCount = issues.length
  const options: PluginDirectorySectionOptions = {
    activationErrors,
    issues,
    filter,
    query,
    alphabetical: props.alphabetical,
    installedExpanded: props.installedExpanded,
    highlightId: props.highlightId,
    onOpenPlugin: props.onOpenPlugin,
    onOpenBuiltin: props.onOpenBuiltin,
    onOpenDiagnostics: props.onOpenDiagnostics,
    onToggleInstalled: props.onToggleInstalled,
  }
  const sections = pluginDirectorySections(view, options)
  return (
    <div className="plugin-page">
      <h1 className="plugin-page-title" data-plugin-heading tabIndex={-1}>
        插件
      </h1>
      <DirectoryToolbar props={props} issueCount={issueCount} />
      <div className="plugin-directory-sections">
        {sections.length ? (
          sections.map((section) => <SectionBlock key={section.key} section={section} busy={busy} refreshing={refreshing} onRefresh={props.onRefresh} />)
        ) : (
          <EmptyDirectory loading={view === null} loadFailed={loadFailed} busy={busy} refreshing={refreshing} filter={filter} query={query} onRefresh={props.onRefresh} onOpenAdd={props.onOpenAdd} />
        )}
      </div>
    </div>
  )
}
