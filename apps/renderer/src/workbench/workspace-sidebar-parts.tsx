/** Presentational header, project list and footer sections for the workspace sidebar. */

import type { ReactElement } from 'react'
import { NavLink } from 'react-router'
import { ChevronDown, Folder, Plus, Settings } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'
import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarGroupAction,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarMenuAction,
  SidebarMenuSub,
  SidebarMenuSubItem,
  SidebarSeparator,
} from '@workspace/ui/components/sidebar'
import { SchedulesButton } from '../automation/schedules-button.tsx'
import { newConversation, useWorkspaceShell } from './workspace-shell.ts'
import { SessionNavItem } from './sessions/session-nav.tsx'
import { WorkspaceSidebarHeader } from './workspace-sidebar-header.tsx'
import { sessionWatermark } from './sessions/session-watermark.ts'
import type { SessionEntry } from '@workspace/shared/sessions'
import type { SessionSidebarController } from './workspace-sidebar-state.ts'

type SessionProject = NonNullable<SessionSidebarController['local']>['projects'][number]

/** Header with brand link, new-session command, search, filters and search feedback. */
export const WorkspaceSidebarHeaderSection = ({ controller }: { controller: SessionSidebarController }): ReactElement => {
  const { pathname, query, setQuery, creatingSession, projectId, showWorkspace, range, setRange, directory, act, setManagementError, needle, search, results, managementError, setOpenMobile } =
    controller
  return (
    <WorkspaceSidebarHeader
      pathname={pathname}
      query={query}
      onQuery={setQuery}
      creatingSession={creatingSession}
      onNewConversation={(): void => {
        void newConversation(projectId).then((opened): void => {
          if (opened) showWorkspace()
        })
      }}
      range={range}
      onRange={setRange}
      sort={directory?.sort ?? 'recent'}
      onSort={(sort): void => {
        void act({ kind: 'sort', value: sort }).catch((error: unknown): void => setManagementError(error instanceof Error ? error.message : '排序未保存'))
      }}
      needle={needle}
      search={search}
      resultCount={results.length}
      managementError={managementError}
      closeMobile={(): void => setOpenMobile(false)}
    />
  )
}

/** One project group with collapsible session rows and new-conversation action. */
const SessionProjectItem = ({ controller, project }: { controller: SessionSidebarController; project: SessionProject }): ReactElement => {
  const { scopeId, generation, needle, range, entriesByProject, view, revealId, watermarks, raisedWatermarks, expanded, projectId, creatingSession, setExpanded, showWorkspace } = controller
  const rows = entriesByProject.get(project.id) ?? []
  const key = JSON.stringify([scopeId, generation, project.id, needle, range])
  const listKey = needle ? key : `${scopeId}/${generation}/${project.id}`
  const baseline = sessionWatermark(rows, 5, view.selectedTaskId ?? undefined, revealId)
  const watermark = needle ? (watermarks[listKey] ?? 5) : Math.max(raisedWatermarks[listKey] ?? 5, baseline)
  const open = !!needle || (expanded[project.id] ?? project.id === projectId)
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        className="project-nav-button"
        isActive={project.id === projectId}
        aria-expanded={open}
        aria-controls={`project-sessions-${project.id}`}
        onClick={(): void => setExpanded((saved) => ({ ...saved, [project.id]: !open }))}
        title={project.name}
      >
        <Folder />
        <span>{project.name}</span>
        <ChevronDown className="project-chevron ml-auto" />
      </SidebarMenuButton>
      <SidebarMenuAction
        aria-label={`在 ${project.name} 中新建会话`}
        disabled={creatingSession}
        onClick={(): void => {
          void newConversation(project.id).then((opened): void => {
            if (!opened) return
            setExpanded((saved) => ({ ...saved, [project.id]: true }))
            showWorkspace()
          })
        }}
      >
        <Plus />
      </SidebarMenuAction>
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
  const { needle, creating, sessionId, view, resultsById, openEntry, act, setWatermarks } = controller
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
  const { local, projects, needle, search, searchKey, setOpenMobile } = controller
  return (
    <SidebarContent className="overflow-x-hidden">
      <SidebarGroup className="px-3">
        <SidebarGroupLabel>工作区</SidebarGroupLabel>
        <SidebarGroupAction
          className="right-3"
          aria-label="创建项目"
          onClick={(): void => {
            setOpenMobile(false)
            useWorkspaceShell.setState({ projectOpen: true })
          }}
        >
          <Plus />
        </SidebarGroupAction>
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
        {!local?.projects.length ? <p className="sidebar-hint">暂无项目</p> : null}
      </SidebarGroup>
    </SidebarContent>
  )
}

/** Schedules button, settings navigation and mobile close behavior. */
export const WorkspaceSidebarFooter = ({ controller }: { controller: SessionSidebarController }): ReactElement => {
  const { scopeId, generation, pathname, setOpenMobile } = controller
  return (
    <SidebarFooter className="gap-2 px-3 pb-3">
      {scopeId && generation ? <SchedulesButton scope={{ scopeId, generation }} /> : null}
      <SidebarSeparator />
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton asChild>
            <NavLink viewTransition={pathname !== '/settings'} to="/settings" onClick={(): void => setOpenMobile(false)}>
              <Settings />
              <span>本机设置</span>
            </NavLink>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarFooter>
  )
}
