/** Presentational header, project list and footer sections for the workspace sidebar. */

import type { ReactElement } from 'react'
import { NavLink, useSearchParams } from 'react-router'
import { ChevronDown, FolderOpen, ListFilter, Plus, Settings } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@workspace/ui/components/dropdown-menu'
import { SidebarContent, SidebarFooter, SidebarGroup, SidebarMenu, SidebarMenuItem, SidebarMenuButton, SidebarMenuSub, SidebarMenuSubItem, SidebarSeparator } from '@workspace/ui/components/sidebar'
import { sessionSortFor, type SessionEntry, type SessionSort } from '@workspace/shared/sessions'
import { SchedulesButton } from '../automation/schedules-button.tsx'
import { newConversation } from './workspace-shell.ts'
import { SessionNavItem } from './sessions/session-nav.tsx'
import { WorkspaceSidebarHeader } from './workspace-sidebar-header.tsx'
import { sessionWatermark } from './sessions/session-watermark.ts'
import type { SessionSidebarController } from './workspace-sidebar-state.ts'

type SessionProject = NonNullable<SessionSidebarController['local']>['projects'][number]

/** Header commands, expandable search, plugins shortcut, more menu and search feedback. */
export const WorkspaceSidebarHeaderSection = ({ controller }: { controller: SessionSidebarController }): ReactElement => {
  const [params] = useSearchParams()
  const {
    pathname,
    query,
    setQuery,
    searchOpen,
    setSearchOpen,
    creatingSession,
    projectId,
    busy,
    openProject,
    showWorkspace,
    range,
    setRange,
    needle,
    search,
    results,
    managementError,
    setOpenMobile,
  } = controller
  const pluginsActive = pathname === '/settings' && params.get('tab') === 'plugins'
  return (
    <WorkspaceSidebarHeader
      pathname={pathname}
      query={query}
      onQuery={setQuery}
      searchOpen={searchOpen}
      onSearchOpenChange={setSearchOpen}
      creatingSession={creatingSession}
      onNewConversation={(): void => {
        if (!projectId) {
          setOpenMobile(false)
          void openProject()
          return
        }
        void newConversation(projectId).then((opened): void => {
          if (opened) showWorkspace()
        })
      }}
      pluginsActive={pluginsActive}
      range={range}
      onRange={setRange}
      busy={busy}
      onOpenProject={(): void => {
        setOpenMobile(false)
        void openProject(false)
      }}
      needle={needle}
      search={search}
      resultCount={results.length}
      managementError={managementError}
      closeMobile={(): void => setOpenMobile(false)}
    />
  )
}

const ProjectSortMenu = ({ project, sort, disabled, onSort }: { project: SessionProject; sort: SessionSort; disabled: boolean; onSort: (sort: SessionSort) => void }): ReactElement => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <button type="button" className="project-row-action" aria-label={`排序 ${project.name} 的会话`} title="会话排序" disabled={disabled}>
        <ListFilter aria-hidden="true" />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent side="bottom" align="end" sideOffset={4} className="sidebar-command-menu">
      <DropdownMenuLabel className="sidebar-command-menu-label">会话排序</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={sort} onValueChange={(value): void => (value === 'recent' || value === 'manual' ? onSort(value) : undefined)}>
        <DropdownMenuRadioItem value="recent">最近更新</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="manual">手动排序</DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>
)

const ProjectRowActions = ({
  project,
  sort,
  sortDisabled,
  creatingSession,
  onNew,
  onSort,
}: {
  project: SessionProject
  sort: SessionSort
  sortDisabled: boolean
  creatingSession: boolean
  onNew: () => void
  onSort: (sort: SessionSort) => void
}): ReactElement => (
  <div className="project-row-actions">
    <button type="button" className="project-row-action" aria-label={`在 ${project.name} 中新建会话`} title={`在 ${project.name} 中新建会话`} disabled={creatingSession} onClick={onNew}>
      <Plus aria-hidden="true" />
    </button>
    <ProjectSortMenu project={project} sort={sort} disabled={sortDisabled} onSort={onSort} />
  </div>
)

/** One project group with hover-only new-session and per-project sort actions. */
const SessionProjectItem = ({ controller, project }: { controller: SessionSidebarController; project: SessionProject }): ReactElement => {
  const {
    scopeId,
    generation,
    needle,
    range,
    directory,
    entriesByProject,
    view,
    revealId,
    watermarks,
    raisedWatermarks,
    expanded,
    projectId,
    creatingSession,
    setExpanded,
    setManagementError,
    showWorkspace,
    act,
  } = controller
  const rows = entriesByProject.get(project.id) ?? []
  const key = JSON.stringify([scopeId, generation, project.id, needle, range])
  const listKey = needle ? key : `${scopeId}/${generation}/${project.id}`
  const baseline = sessionWatermark(rows, 5, view.selectedTaskId ?? undefined, revealId)
  const watermark = needle ? (watermarks[listKey] ?? 5) : Math.max(raisedWatermarks[listKey] ?? 5, baseline)
  const open = expanded[project.id] ?? (!!needle || project.id === projectId)
  return (
    <SidebarMenuItem className="project-menu-item" data-project-id={project.id}>
      <SidebarMenuButton
        className="project-nav-button"
        aria-current={project.id === projectId ? 'true' : undefined}
        aria-expanded={open}
        aria-controls={open ? `project-sessions-${project.id}` : undefined}
        onClick={(): void => setExpanded((saved) => ({ ...saved, [project.id]: !open }))}
        title={project.folder?.path ?? project.name}
      >
        <span>{project.name}</span>
        <ChevronDown className="project-chevron" aria-hidden="true" />
      </SidebarMenuButton>
      <ProjectRowActions
        project={project}
        sort={sessionSortFor(directory, project.id)}
        sortDisabled={!directory}
        creatingSession={creatingSession}
        onNew={(): void => {
          void newConversation(project.id).then((opened): void => {
            if (!opened) return
            setExpanded((saved) => ({ ...saved, [project.id]: true }))
            showWorkspace()
          })
        }}
        onSort={(value): void => {
          setManagementError('')
          void act({ kind: 'sort', projectId: project.id, value }).catch((error: unknown): void => setManagementError(error instanceof Error ? error.message : '排序未保存'))
        }}
      />
      {open ? <SessionProjectSessions controller={controller} project={project} rows={rows} listKey={listKey} watermark={watermark} baseline={baseline} /> : null}
    </SidebarMenuItem>
  )
}

/** Session rows within one expanded project and the show-more control. */
const SessionProjectSessions = ({
  controller,
  project,
  rows,
  listKey,
  watermark,
  baseline,
}: {
  controller: SessionSidebarController
  project: SessionProject
  rows: SessionEntry[]
  listKey: string
  watermark: number
  baseline: number
}): ReactElement => {
  const { needle, creating, sessionId, view, resultsById, openEntry, deleteEntry, act, setWatermarks } = controller
  return (
    <SidebarMenuSub id={`project-sessions-${project.id}`}>
      {rows.slice(0, watermark).map((entry: SessionEntry): ReactElement => (
        <SessionNavItem
          key={entry.id}
          entry={entry}
          active={entry.draft ? sessionId === entry.id : !creating && view.selectedTaskId === entry.taskId}
          searching={!!needle}
          snippet={resultsById.get(entry.id)?.snippet}
          onOpen={(): void => openEntry(entry, project.id)}
          onDelete={(): void => deleteEntry(entry)}
          act={act}
        />
      ))}
      {rows.length > (needle ? 5 : baseline) ? (
        <SidebarMenuSubItem>
          <Button
            variant="ghost"
            size="sm"
            onClick={(): void => setWatermarks((saved) => ({ ...saved, [listKey]: watermark >= rows.length ? 5 : rows.length - watermark <= 5 ? Infinity : watermark + 5 }))}
          >
            {watermark >= rows.length ? '收起会话' : `显示更多会话（${rows.length - watermark}）`}
          </Button>
        </SidebarMenuSubItem>
      ) : null}
    </SidebarMenuSub>
  )
}

/** Workspace project tree, search-empty feedback and no-project hint. */
export const WorkspaceSidebarProjects = ({ controller }: { controller: SessionSidebarController }): ReactElement => {
  const { local, projects, needle, search, searchKey, busy, openProject, setOpenMobile } = controller
  return (
    <SidebarContent className="overflow-x-hidden">
      <SidebarGroup className="sidebar-projects px-3">
        <SidebarMenu>
          {projects.map((project): ReactElement => (
            <SessionProjectItem key={project.id} controller={controller} project={project} />
          ))}
        </SidebarMenu>
        {needle && search.key === searchKey && !search.busy && !search.error && !projects.length ? (
          <p role="status" className="sidebar-hint">
            没有匹配的会话
          </p>
        ) : null}
        {!local?.projects.length ? (
          <div className="sidebar-empty-projects">
            <p>暂无项目</p>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={(): void => {
                setOpenMobile(false)
                void openProject(false)
              }}
            >
              <FolderOpen aria-hidden="true" />
              打开项目文件夹
            </Button>
          </div>
        ) : null}
      </SidebarGroup>
    </SidebarContent>
  )
}

/** Schedules button, settings navigation and mobile close behavior. */
export const WorkspaceSidebarFooter = ({ controller }: { controller: SessionSidebarController }): ReactElement => {
  const { scopeId, generation, pathname, setOpenMobile, setQuery, setSearchOpen } = controller
  return (
    <SidebarFooter className="gap-2 px-3 pb-3">
      {scopeId && generation ? <SchedulesButton scope={{ scopeId, generation }} /> : null}
      <SidebarSeparator />
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton asChild>
            <NavLink
              viewTransition={pathname !== '/settings'}
              to="/settings"
              onClick={(): void => {
                setQuery('')
                setSearchOpen(false)
                setOpenMobile(false)
              }}
            >
              <Settings />
              <span>本机设置</span>
            </NavLink>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarFooter>
  )
}
