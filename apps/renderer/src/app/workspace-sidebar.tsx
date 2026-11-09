import { useShallow } from 'zustand/react/shallow'
import { SchedulesButton } from '../schedules/schedules-dialog.tsx'
import { sessionWatermark } from '../sessions/session-watermark.ts'
import { useEffect, useRef, useState, type ReactElement } from 'react'
import { NavLink, useNavigate } from 'react-router'
import { ChevronDown, Folder, MessageSquare, Moon, Plus, Search, Settings, SquarePen, UserRound } from 'lucide-react'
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
  SidebarMenuSub,
  SidebarMenuSubItem,
  SidebarMenuSubButton,
  SidebarSeparator,
  useSidebar,
} from '@workspace/ui/components/sidebar'
import { useLocalView } from './local-state.ts'
import { resolveWorkbenchSelection, selectWorkbench, useWorkbench, refreshWorkbench } from './workbench-state.ts'
import { useProfileView } from './profile-state.ts'
import { newConversation, useWorkspaceShell } from './workspace-shell.ts'
import type { SessionAction, SessionEntry } from '@workspace/contracts'
import { Select, SelectTrigger, SelectValue, SelectContent, SelectGroup, SelectItem } from '@workspace/ui/components/select'
import { Badge } from '@workspace/ui/components/badge'
import { SessionActions } from '../sessions/session-actions.tsx'
import { createSessionSearchController, type SearchView } from '../sessions/session-search.ts'

/** Keep workspace navigation available across chat and settings, with a drawer on small viewports. */
const SessionSidebar = (): ReactElement => {
  const local = useLocalView((state) => state.snapshot)
  const profile = useProfileView((state) => state.profile)
  const view = useWorkbench(useShallow((state) => ({ snapshot: state.snapshot, projectId: state.projectId, taskId: state.taskId, details: state.details })))
  const creating = useWorkspaceShell((state): boolean => state.creating)
  const creatingSession = useWorkspaceShell((state) => state.creatingSession)
  const selection = resolveWorkbenchSelection(view.snapshot, view)
  const projectId = local?.projects.find((item): boolean => item.id === view.projectId)?.id ?? selection?.projectId ?? local?.projects[0]?.id
  const [query, setQuery] = useState('')
  const needle = query.trim().toLocaleLowerCase()
  const [archived, setArchived] = useState(false)
  const [search, setSearch] = useState<SearchView & { key: string }>({ key: '', query: '', results: [], busy: false, error: false, limited: false, unavailable: 0 })
  const [managementError, setManagementError] = useState('')
  const [watermarks, setWatermarks] = useState<Record<string, number>>({})
  const [revealId, setRevealId] = useState<string>()
  const scopeId = local?.scopeId,
    generation = local?.generation
  const localAccess = useLocalView((state) => state.accessKey)
  const committedAccess = useWorkbench((state) => state.accessKey)
  const access = JSON.stringify([localAccess, committedAccess])
  const directory = view.snapshot?.scopeId === scopeId && view.snapshot?.generation === generation ? view.snapshot?.sessions : undefined
  // Body results are invalidated by access and membership changes, not harmless polling revisions.
  const membership = JSON.stringify(directory?.entries.map((row) => [row.id, row.taskId, row.taskVersion]))
  const searchKey = JSON.stringify([scopeId, generation, needle, access, membership])
  useEffect((): (() => void) => {
    const searcher = createSessionSearchController(
      (input) => window.harness!.searchSessions(input),
      (value): void => setSearch({ ...value, key: searchKey }),
    )
    if (scopeId && generation) searcher.search({ scopeId, generation }, needle)
    else searcher.clear()
    return searcher.clear
  }, [scopeId, generation, needle, searchKey])
  const results = search.key === searchKey ? search.results : []
  const entries = (directory?.entries ?? []).filter((entry) =>
    needle
      ? `${entry.title} ${local?.projects.find((row) => row.id === entry.projectId)?.name ?? ''}`.toLocaleLowerCase().includes(needle) || results.some((row) => row.id === entry.id)
      : entry.archived === archived,
  )
  const projects = local?.projects.filter((project): boolean => !needle || entries.some((entry) => entry.projectId === project.id) || project.name.toLocaleLowerCase().includes(needle)) ?? []
  const raisedWatermarks = needle
    ? watermarks
    : projects.reduce((marks, project) => {
        if (project.id !== projectId) return marks
        const key = `${scopeId}/${generation}/${project.id}`
        const required = sessionWatermark(
          entries.filter((entry) => entry.projectId === project.id),
          marks[key] ?? 5,
          selection?.taskId ?? undefined,
          revealId,
        )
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
  const read = useRef('')
  const selectedEntry = directory?.entries.find((entry) => entry.taskId === selection?.taskId)
  const readKey =
    !creating && view.details?.taskId === selection?.taskId && !view.details?.conversation?.unavailable && selectedEntry?.unread ? `${scopeId}:${selectedEntry.id}:${selectedEntry.completion}` : ''
  useEffect((): void => {
    if (!readKey || read.current === readKey || !selectedEntry || !scopeId || !generation || !directory) return
    read.current = readKey
    void window
      .harness!.manageSession({ scopeId, generation, revision: directory.revision, action: { kind: 'seen', id: selectedEntry.id, completion: selectedEntry.completion } })
      .then((): Promise<void> | undefined =>
        useLocalView.getState().snapshot?.scopeId === scopeId && useLocalView.getState().snapshot?.generation === generation ? refreshWorkbench({ scopeId, generation }) : undefined,
      )
      .catch((): void => {
        read.current = ''
      })
  }, [readKey, selectedEntry, scopeId, generation, directory])
  const navigate = useNavigate()
  const { setOpenMobile } = useSidebar()
  /** Dismiss mobile navigation before showing the selected workspace. */
  const showWorkspace = (): void => {
    setOpenMobile(false)
    void navigate('/')
  }
  return (
    <Sidebar>
      <SidebarHeader className="gap-4 px-3 pt-4 pb-2">
        <NavLink to="/" className="brand" aria-label="Twilight Harness 首页" onClick={(): void => setOpenMobile(false)}>
          <Moon className="brand-mark" aria-hidden="true" />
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
      <div className="flex gap-2 px-3 pb-2">
        <Select value={archived ? 'archived' : 'active'} onValueChange={(value): void => setArchived(value === 'archived')}>
          <SelectTrigger aria-label="会话范围" size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="active">进行与历史</SelectItem>
              <SelectItem value="archived">已归档</SelectItem>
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
          <Badge variant="secondary">本机已授权范围</Badge>
          <p>标题与项目即时匹配；正文仅搜索此电脑可读取的历史。</p>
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
        <SidebarGroup>
          <SidebarGroupLabel>工作区</SidebarGroupLabel>
          <SidebarGroupAction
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
              const rows = entries.filter((entry) => entry.projectId === project.id)
              const key = `${scopeId}/${generation}/${project.id}`
              const baseline = sessionWatermark(rows, 5, selection?.taskId ?? undefined, revealId)
              const watermark = needle ? rows.length : Math.max(raisedWatermarks[key] ?? 5, baseline)
              return (
                <SidebarMenuItem key={project.id}>
                  <SidebarMenuButton
                    isActive={project.id === projectId}
                    onClick={(): void => {
                      void newConversation(project.id).then((opened): void => {
                        if (opened) showWorkspace()
                      })
                    }}
                    title={project.name}
                  >
                    <Folder />
                    <span>{project.name}</span>
                    {project.id === projectId ? <ChevronDown className="ml-auto" /> : null}
                  </SidebarMenuButton>
                  {project.id === projectId || needle ? (
                    <SidebarMenuSub>
                      {rows.slice(0, watermark).map((entry: SessionEntry): ReactElement => (
                        <SidebarMenuSubItem key={entry.id} data-session-id={entry.id} className="session-nav-item">
                          <SidebarMenuSubButton
                            asChild
                            className="session-nav-button"
                            isActive={entry.draft ? useWorkspaceShell.getState().sessionId === entry.id : !creating && selection?.taskId === entry.taskId}
                          >
                            <button
                              type="button"
                              aria-label={`任务 ${entry.taskId.slice(0, 8)} ${entry.title}`}
                              title={`${entry.title} · ${entry.status}`}
                              onClick={(): void => {
                                setRevealId(entry.id)
                                setQuery('')
                                setArchived(entry.archived)
                                selectWorkbench(project.id, entry.taskId)
                                useWorkspaceShell.setState({ creating: entry.draft, sessionId: entry.draft ? entry.id : undefined, draft: '', sessionError: '' })
                                showWorkspace()
                                if (needle)
                                  requestAnimationFrame((): void => {
                                    const row = document.querySelector(`[data-session-id="${CSS.escape(entry.id)}"]`)
                                    row?.scrollIntoView({ block: 'nearest' })
                                    row?.querySelector<HTMLButtonElement>('.session-nav-button')?.focus()
                                  })
                              }}
                            >
                              <MessageSquare />
                              <span className="session-nav-text">
                                <span className="truncate">
                                  {entry.pinned ? '★ ' : ''}
                                  {entry.title}
                                </span>
                                <small>
                                  {entry.unread ? '未读完成' : entry.status}
                                  {entry.archived ? ' · 已归档' : ''}
                                </small>
                                {needle && results.find((row) => row.id === entry.id)?.snippet ? (
                                  <small className="session-snippet">{results.find((row) => row.id === entry.id)!.snippet}</small>
                                ) : null}
                              </span>
                            </button>
                          </SidebarMenuSubButton>
                          <SessionActions entry={entry} act={act} />
                        </SidebarMenuSubItem>
                      ))}
                      {!needle && rows.length > baseline ? (
                        <SidebarMenuSubItem>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={(): void => setWatermarks((saved) => ({ ...saved, [key]: watermark >= rows.length ? 5 : rows.length - watermark <= 5 ? Infinity : watermark + 5 }))}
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
          {needle && !projects.length ? (
            <p role="status" className="sidebar-hint">
              没有匹配的会话
            </p>
          ) : null}
          {!local?.projects.length ? <p className="sidebar-hint">创建一个项目，开始你的第一段会话。</p> : null}
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="gap-3 px-3 pb-4">
        {scopeId && generation ? <SchedulesButton scope={{ scopeId, generation }} /> : null}
        <SidebarSeparator />
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild>
              <NavLink to="/settings" onClick={(): void => setOpenMobile(false)}>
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
                void navigate('/settings?tab=general')
              }}
            >
              <UserRound />
              <span className="flex min-w-0 flex-col gap-1">
                <span className="truncate" data-testid="profile-name">
                  {profile?.id ?? '本机工作区'}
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
