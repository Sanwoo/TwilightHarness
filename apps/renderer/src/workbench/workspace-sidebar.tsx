import { useShallow } from 'zustand/react/shallow'
import { SchedulesButton } from '../automation/schedules-button.tsx'
import { sessionWatermark } from './sessions/session-watermark.ts'
import { useEffect, useState, type ReactElement } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router'
import { ChevronDown, Folder, Pin, Plus, Search, Settings, SquarePen, UserRound } from 'lucide-react'
import { InputGroup, InputGroupInput, InputGroupAddon } from '@workspace/ui/components/input-group'
import { Button } from '@workspace/ui/components/button'
import {
  Sidebar,
  SidebarHeader,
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
  SidebarMenuSubButton,
  SidebarSeparator,
  useSidebar,
} from '@workspace/ui/components/sidebar'
import { useLocalView } from '../app/local-state.ts'
import { resolveWorkbenchSelection, useWorkbench, refreshWorkbench } from './workbench-state.ts'
import { useProfileView } from '../app/profile-state.ts'
import { newConversation, openWorkspaceSession, useWorkspaceShell } from './workspace-shell.ts'
import type { SessionAction, SessionEntry } from '@workspace/shared'
import { Select, SelectTrigger, SelectValue, SelectContent, SelectGroup, SelectItem } from '@workspace/ui/components/select'
import { SessionActions } from './sessions/session-actions.tsx'
import { createSessionSearchController, type SearchView } from './sessions/session-search.ts'

/** Keep workspace navigation available across chat and settings, with a drawer on small viewports. */
const SessionSidebar = (): ReactElement => {
  const local = useLocalView(useShallow((state) => (state.snapshot ? { scopeId: state.snapshot.scopeId, generation: state.snapshot.generation, projects: state.snapshot.projects } : null)))
  const profileId = useProfileView((state) => state.profile?.id)
  const view = useWorkbench(
    useShallow((state) => {
      const selection = resolveWorkbenchSelection(state.snapshot, state)
      return {
        scopeId: state.snapshot?.scopeId,
        generation: state.snapshot?.generation,
        sessions: state.snapshot?.sessions,
        projectId: state.projectId,
        selectedProjectId: selection?.projectId,
        selectedTaskId: selection?.taskId,
      }
    }),
  )
  const creating = useWorkspaceShell((state): boolean => state.creating)
  const creatingSession = useWorkspaceShell((state) => state.creatingSession)
  const sessionId = useWorkspaceShell((state) => state.sessionId)
  const projectId = local?.projects.find((item): boolean => item.id === view.projectId)?.id ?? view.selectedProjectId ?? local?.projects[0]?.id
  const [query, setQuery] = useState('')
  const needle = query.trim().toLocaleLowerCase()
  const [range, setRange] = useState<'active' | 'archived' | 'all'>('active')
  const [search, setSearch] = useState<SearchView & { key: string }>({ key: '', query: '', results: [], busy: false, error: false, limited: false, unavailable: 0 })
  const [managementError, setManagementError] = useState('')
  const [watermarks, setWatermarks] = useState<Record<string, number>>({})
  const [revealId, setRevealId] = useState<string>()
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const scopeId = local?.scopeId,
    generation = local?.generation
  const localAccess = useLocalView((state) => state.accessKey)
  const committedAccess = useWorkbench((state) => state.accessKey)
  const access = JSON.stringify([localAccess, committedAccess])
  const directory = view.scopeId === scopeId && view.generation === generation ? view.sessions : undefined
  // Body results are invalidated by access and membership changes, not harmless polling revisions.
  const membership = JSON.stringify(directory?.entries.map((row) => [row.id, row.taskId, row.taskVersion]))
  const searchKey = JSON.stringify([scopeId, generation, needle, range, access, membership])
  useEffect((): (() => void) => {
    const searcher = createSessionSearchController(
      (input) => window.harness!.searchSessions(input),
      (value): void => setSearch({ ...value, key: searchKey }),
    )
    if (scopeId && generation) searcher.search({ scopeId, generation }, needle, range)
    else searcher.clear()
    return searcher.clear
  }, [scopeId, generation, needle, range, searchKey])
  const results = search.key === searchKey ? search.results : []
  const resultsById = new Map(results.map((result) => [result.id, result]))
  const projectsById = new Map(local?.projects.map((project) => [project.id, project]))
  const entries = (directory?.entries ?? []).filter(
    (entry) =>
      (range === 'all' || entry.archived === (range === 'archived')) &&
      (!needle || `${entry.title} ${projectsById.get(entry.projectId)?.name ?? ''}`.toLocaleLowerCase().includes(needle) || resultsById.has(entry.id)),
  )
  const entriesByProject = entries.reduce((groups, entry) => {
    const rows = groups.get(entry.projectId)
    if (rows) rows.push(entry)
    else groups.set(entry.projectId, [entry])
    return groups
  }, new Map<string, SessionEntry[]>())
  const projects = local?.projects.filter((project): boolean => !needle || entriesByProject.has(project.id)) ?? []
  const raisedWatermarks = needle
    ? watermarks
    : projects.reduce((marks, project) => {
        if (project.id !== projectId) return marks
        const key = `${scopeId}/${generation}/${project.id}`
        const required = sessionWatermark(entriesByProject.get(project.id) ?? [], marks[key] ?? 5, view.selectedTaskId ?? undefined, revealId)
        return required > (marks[key] ?? 5) ? { ...marks, [key]: required } : marks
      }, watermarks)
  // Automatic raises persist until collapse, as in DSH's session tree.
  if (raisedWatermarks !== watermarks) setWatermarks(raisedWatermarks)
  /** Commit against the displayed directory revision and ignore old-profile responses. */
  const act = async (action: SessionAction): Promise<void> => {
    if (!scopeId || !generation || !directory) throw new Error('会话列表尚未就绪。')
    try {
      const sessions = await window.harness!.manageSession({ scopeId, generation, revision: directory.revision, action })
      if (useLocalView.getState().snapshot?.scopeId !== scopeId || useLocalView.getState().snapshot?.generation !== generation) return
      useWorkbench.setState((saved) => ({
        snapshot: saved.snapshot ? { ...saved.snapshot, sessions } : null,
        titles: Object.fromEntries(sessions.entries.map((entry) => [entry.taskId, entry.title])),
      }))
    } finally {
      if (useLocalView.getState().snapshot?.scopeId === scopeId && useLocalView.getState().snapshot?.generation === generation) void refreshWorkbench({ scopeId, generation })
    }
  }
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { setOpenMobile } = useSidebar()
  /** Dismiss mobile navigation before showing the selected workspace. */
  const showWorkspace = (): void => {
    setOpenMobile(false)
    void navigate('/', { viewTransition: pathname !== '/' })
  }
  return (
    <Sidebar>
      <SidebarHeader className="gap-2 px-3 pt-2 pb-2">
        <NavLink viewTransition={pathname !== '/'} to="/" className="brand" aria-label="Twilight Harness 首页" onClick={(): void => setOpenMobile(false)}>
          <img className="brand-mark" src="./icon.png" width={24} height={24} alt="" />
          <span>Twilight</span>
        </NavLink>
        <Button
          variant="secondary"
          className="sidebar-new-chat"
          aria-busy={creatingSession}
          onClick={(): void => {
            void newConversation(projectId).then((opened): void => {
              if (opened) showWorkspace()
            })
          }}
        >
          <SquarePen data-icon="inline-start" />
          新会话
        </Button>
        <InputGroup className="sidebar-search">
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput aria-label="搜索会话" placeholder="搜索会话" maxLength={500} value={query} onChange={(event): void => setQuery(event.target.value)} />
        </InputGroup>
      </SidebarHeader>
      <div className="sidebar-filters flex gap-2 px-3 pb-2">
        <Select
          value={range}
          onValueChange={(value): void => {
            if (value === 'active' || value === 'archived' || value === 'all') setRange(value)
          }}
        >
          <SelectTrigger aria-label="会话范围" size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="active">未归档</SelectItem>
              <SelectItem value="archived">已归档</SelectItem>
              <SelectItem value="all">全部</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
        <Select
          value={directory?.sort ?? 'recent'}
          onValueChange={(value): void => {
            void act({ kind: 'sort', value: value === 'manual' ? 'manual' : 'recent' }).catch((error: unknown): void => setManagementError(error instanceof Error ? error.message : '排序未保存'))
          }}
        >
          <SelectTrigger aria-label="会话排序" size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="recent">最近更新</SelectItem>
              <SelectItem value="manual">手动排序</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>
      {needle ? (
        <div className="sidebar-hint" role="status">
          <p>搜索标题、项目与本机可读历史</p>
          <p>
            {search.busy ? '正在检索正文…' : search.error ? '正文搜索未完成，请修改查询重试。' : `正文匹配 ${results.length} 项`}
            {search.unavailable ? ` · ${search.unavailable} 项正文不可访问` : ''}
            {search.limited ? ' · 请缩小查询' : ''}
          </p>
        </div>
      ) : null}
      {managementError ? (
        <p role="alert" className="sidebar-hint">
          {managementError}
        </p>
      ) : null}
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
            {projects.map((project): ReactElement => {
              const rows = entriesByProject.get(project.id) ?? []
              const key = JSON.stringify([scopeId, generation, project.id, needle, range])
              const listKey = needle ? key : `${scopeId}/${generation}/${project.id}`
              const baseline = sessionWatermark(rows, 5, view.selectedTaskId ?? undefined, revealId)
              const watermark = needle ? (watermarks[listKey] ?? 5) : Math.max(raisedWatermarks[listKey] ?? 5, baseline)
              const open = !!needle || (expanded[project.id] ?? project.id === projectId)
              return (
                <SidebarMenuItem key={project.id}>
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
                  {open ? (
                    <SidebarMenuSub id={`project-sessions-${project.id}`}>
                      {rows.slice(0, watermark).map((entry: SessionEntry): ReactElement => {
                        const status = entry.unread ? '未读完成' : entry.status
                        const detail = [status !== entry.title ? status : '', entry.archived ? '已归档' : ''].filter(Boolean).join(' · ')
                        return (
                          <SidebarMenuSubItem key={entry.id} data-session-id={entry.id} data-search={!!needle && !!resultsById.get(entry.id)?.snippet} className="session-nav-item">
                            <SidebarMenuSubButton asChild className="session-nav-button" isActive={entry.draft ? sessionId === entry.id : !creating && view.selectedTaskId === entry.taskId}>
                              <button
                                type="button"
                                aria-label={entry.title}
                                aria-describedby={detail || entry.pinned ? `session-meta-${entry.id}` : undefined}
                                title={detail ? `${entry.title} · ${detail}` : entry.title}
                                onClick={(): void => {
                                  setRevealId(entry.id)
                                  setExpanded((saved) => ({ ...saved, [project.id]: true }))
                                  setQuery('')
                                  openWorkspaceSession(entry)
                                  showWorkspace()
                                  if (needle)
                                    requestAnimationFrame((): void => {
                                      const row = document.querySelector(`[data-session-id="${CSS.escape(entry.id)}"]`)
                                      row?.scrollIntoView({ block: 'nearest' })
                                      row?.querySelector<HTMLButtonElement>('.session-nav-button')?.focus()
                                    })
                                }}
                              >
                                <span className="session-nav-text">
                                  <span className="session-title">
                                    {entry.unread ? <span className="session-unread-dot" aria-hidden="true" /> : null}
                                    {entry.pinned ? <Pin aria-label="已置顶" /> : null}
                                    <span className="truncate">{entry.title}</span>
                                  </span>
                                  {detail || entry.pinned ? (
                                    <small id={`session-meta-${entry.id}`}>
                                      {entry.pinned ? <span className="sr-only">已置顶 </span> : null}
                                      {detail}
                                    </small>
                                  ) : null}
                                  {needle && resultsById.get(entry.id)?.snippet ? <small className="session-snippet">{resultsById.get(entry.id)?.snippet}</small> : null}
                                </span>
                              </button>
                            </SidebarMenuSubButton>
                            <SessionActions entry={entry} act={act} />
                          </SidebarMenuSubItem>
                        )
                      })}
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
                  ) : null}
                </SidebarMenuItem>
              )
            })}
          </SidebarMenu>
          {needle && search.key === searchKey && !search.busy && !search.error && !projects.length ? (
            <p role="status" className="sidebar-hint">
              没有匹配的会话
            </p>
          ) : null}
          {!local?.projects.length ? <p className="sidebar-hint">暂无项目</p> : null}
        </SidebarGroup>
      </SidebarContent>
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
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              onClick={(): void => {
                setOpenMobile(false)
                void navigate('/settings?tab=general', { viewTransition: pathname !== '/settings' })
              }}
            >
              <UserRound />
              <span className="flex min-w-0 flex-col">
                <span className="truncate" data-testid="profile-name">
                  {profileId ?? '本机工作区'}
                </span>
                <span className="text-muted-foreground text-xs">本机 Profile</span>
              </span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  )
}

/** Reset search, dialogs and navigation preferences whenever the profile generation changes. */
export const WorkspaceSidebar = (): ReactElement => {
  const scope = useLocalView((state): string => `${state.snapshot?.scopeId ?? ''}:${state.snapshot?.generation ?? ''}`)
  return <SessionSidebar key={scope} />
}
