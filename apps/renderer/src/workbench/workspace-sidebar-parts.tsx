/** Presentational header, project list and footer sections for the workspace sidebar. */

import type { ReactElement } from 'react'
import { matchPath, NavLink } from 'react-router'
import { ChevronDown, FolderOpen, ListFilter, Plus, Settings } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'
import { TooltipHint } from '@workspace/ui/composites/tooltip-hint'
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@workspace/ui/components/dropdown-menu'
import { SidebarContent, SidebarFooter, SidebarGroup, SidebarMenu, SidebarMenuItem, SidebarMenuButton, SidebarMenuSub, SidebarMenuSubItem } from '@workspace/ui/components/sidebar'
import { sessionSortFor, type SessionEntry, type SessionSort } from '@workspace/shared/sessions'
import { ScheduledNavItem } from '../automation/scheduled-nav.tsx'
import { newConversation } from './workspace-shell.ts'
import { SessionNavItem } from './sessions/session-nav.tsx'
import { WorkspaceSidebarHeader } from './workspace-sidebar-header.tsx'
import { WorkspaceSearchPalette } from './workspace-search-palette.tsx'
import { sessionWatermark } from './sessions/session-watermark.ts'
import type { SessionSidebarController } from './workspace-sidebar-state.ts'

type SessionProject = NonNullable<SessionSidebarController['local']>['projects'][number]

/** Header commands, search palette, plugins shortcut and more menu. */
export const WorkspaceSidebarHeaderSection = ({ controller }: { controller: SessionSidebarController }): ReactElement => {
  const { pathname, setQuery, searchOpen, setSearchOpen, creatingSession, projectId, busy, openProject, showWorkspace, range, setRange, managementError, setOpenMobile } = controller
  const pluginsActive = matchPath({ path: '/plugins', end: true }, pathname) !== null
  return (
    <>
      <WorkspaceSidebarHeader
        searchOpen={searchOpen}
        onSearchOpen={(): void => setSearchOpen(true)}
        onSearchClose={(): void => {
          setQuery('')
          setSearchOpen(false)
        }}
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
        managementError={managementError}
        closeMobile={(): void => setOpenMobile(false)}
      />
      <WorkspaceSearchPalette controller={controller} />
    </>
  )
}

const ProjectSortMenu = ({ project, sort, disabled, onSort }: { project: SessionProject; sort: SessionSort; disabled: boolean; onSort: (sort: SessionSort) => void }): ReactElement => (
  <DropdownMenu>
    <TooltipHint content="会话排序">
      <DropdownMenuTrigger asChild>
        <button type="button" className="project-row-action" aria-label={`排序 ${project.name} 的会话`} disabled={disabled}>
          <ListFilter aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
    </TooltipHint>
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
  onSettings,
}: {
  project: SessionProject
  sort: SessionSort
  sortDisabled: boolean
  creatingSession: boolean
  onNew: () => void
  onSort: (sort: SessionSort) => void
  onSettings: () => void
}): ReactElement => (
  <div className="project-row-actions">
    <ProjectSortMenu project={project} sort={sort} disabled={sortDisabled} onSort={onSort} />
    <TooltipHint content={`在 ${project.name} 中新建会话`}>
      <button type="button" className="project-row-action" aria-label={`在 ${project.name} 中新建会话`} disabled={creatingSession} onClick={onNew}>
        <Plus aria-hidden="true" />
      </button>
    </TooltipHint>
    <TooltipHint content={`项目设置 ${project.name}`}>
      <button type="button" className="project-row-action" aria-label={`项目设置 ${project.name}`} aria-haspopup="dialog" onClick={onSettings}>
        <Settings aria-hidden="true" />
      </button>
    </TooltipHint>
  </div>
)

/** One project group with hover-only new-session, sort and settings actions. */
const SessionProjectItem = ({ controller, project }: { controller: SessionSidebarController; project: SessionProject }): ReactElement => {
  const {
    scopeId,
    generation,
    directory,
    entriesByProject,
    view,
    revealId,
    raisedWatermarks,
    expanded,
    projectId,
    creatingSession,
    setExpanded,
    setManagementError,
    setProjectSettingsId,
    setOpenMobile,
    showWorkspace,
    act,
  } = controller
  const rows = entriesByProject.get(project.id) ?? []
  const listKey = `${scopeId}/${generation}/${project.id}`
  const baseline = sessionWatermark(rows, 5, view.selectedTaskId ?? undefined, revealId)
  const watermark = Math.max(raisedWatermarks[listKey] ?? 5, baseline)
  const open = expanded[project.id] ?? project.id === projectId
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
        onSettings={(): void => {
          setProjectSettingsId(project.id)
          setOpenMobile(false)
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
  const { creating, sessionId, view, openEntry, deleteEntry, act, setWatermarks } = controller
  return (
    <SidebarMenuSub id={`project-sessions-${project.id}`}>
      {rows.slice(0, watermark).map((entry: SessionEntry): ReactElement => (
        <SessionNavItem
          key={entry.id}
          entry={entry}
          active={entry.draft ? sessionId === entry.id : !creating && view.selectedTaskId === entry.taskId}
          onOpen={(): void => openEntry(entry, project.id)}
          onDelete={(): void => deleteEntry(entry)}
          act={act}
        />
      ))}
      {rows.length > baseline ? (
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

/** Workspace project tree and no-project hint. */
export const WorkspaceSidebarProjects = ({ controller }: { controller: SessionSidebarController }): ReactElement => {
  const { projects, busy, openProject, setOpenMobile } = controller
  return (
    <SidebarContent className="overflow-x-hidden">
      <SidebarGroup className="sidebar-projects px-3">
        <SidebarMenu>
          {projects.map((project): ReactElement => (
            <SessionProjectItem key={project.id} controller={controller} project={project} />
          ))}
        </SidebarMenu>
        {!projects.length ? (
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
      <SidebarMenu>
        {scopeId && generation ? (
          <ScheduledNavItem
            scope={{ scopeId, generation }}
            onNavigate={(): void => {
              setQuery('')
              setSearchOpen(false)
              setOpenMobile(false)
            }}
          />
        ) : null}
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
