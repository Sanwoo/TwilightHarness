/** Session sidebar selection, search, watermark and navigation state. */

import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useShallow } from 'zustand/react/shallow'
import { useSidebar } from '@workspace/ui/components/sidebar'
import type { SessionAction, SessionEntry } from '@workspace/shared/sessions'
import { useLocalView } from '../app/local-state.ts'
import { resolveWorkbenchSelection, useWorkbench, refreshWorkbench } from './workbench-state.ts'
import { openWorkspaceSession, openProjectFolder, useWorkspaceShell } from './workspace-shell.ts'
import { sessionWatermark } from './sessions/session-watermark.ts'
import { createSessionSearchController, type SearchView } from './sessions/session-search.ts'
import { desktopClient } from '../app/clients/sessions.ts'
import { scheduleSessionDelete, usePendingSessionDeletes } from './sessions/pending-session-deletes.ts'

const useSessionSidebarSelection = () => {
  const local = useLocalView(useShallow((state) => (state.snapshot ? { scopeId: state.snapshot.scopeId, generation: state.snapshot.generation, projects: state.snapshot.projects } : null)))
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
  const scopeId = local?.scopeId
  const generation = local?.generation
  const localAccess = useLocalView((state) => state.accessKey)
  const busy = useLocalView((state) => state.busy)
  const committedAccess = useWorkbench((state) => state.accessKey)
  const access = JSON.stringify([localAccess, committedAccess])
  const directory = view.scopeId === scopeId && view.generation === generation ? view.sessions : undefined
  const pendingDeletes = usePendingSessionDeletes((state) => state.pending)
  return { local, view, creating, creatingSession, busy, sessionId, projectId, scopeId, generation, access, directory, pendingDeletes }
}

const useSessionSidebarUiState = () => {
  const [query, setQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const needle = query.trim().toLocaleLowerCase()
  const [range, setRange] = useState<'active' | 'archived' | 'all'>('active')
  const [search, setSearch] = useState<SearchView & { key: string }>({ key: '', query: '', results: [], busy: false, error: false, limited: false, unavailable: 0 })
  const [managementError, setManagementError] = useState('')
  const [watermarks, setWatermarks] = useState<Record<string, number>>({})
  const [revealId, setRevealId] = useState<string>()
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  return {
    query,
    setQuery,
    searchOpen,
    setSearchOpen,
    needle,
    range,
    setRange,
    search,
    setSearch,
    managementError,
    setManagementError,
    watermarks,
    setWatermarks,
    revealId,
    setRevealId,
    expanded,
    setExpanded,
  }
}

interface SessionSearchOptions {
  scopeId: string | undefined
  generation: string | undefined
  needle: string
  range: 'active' | 'archived' | 'all'
  access: string
  directory: { entries: SessionEntry[] } | undefined
  search: SearchView & { key: string }
  setSearch: (value: SearchView & { key: string }) => void
}

const useSessionSearch = ({ scopeId, generation, needle, range, access, directory, search, setSearch }: SessionSearchOptions) => {
  // Body results are invalidated by access and membership changes, not harmless polling revisions.
  const membership = JSON.stringify(directory?.entries.map((row) => [row.id, row.taskId, row.taskVersion]))
  const searchKey = JSON.stringify([scopeId, generation, needle, range, access, membership])
  useEffect((): (() => void) => {
    const searcher = createSessionSearchController(
      (input) => desktopClient.searchSessions(input),
      (value): void => setSearch({ ...value, key: searchKey }),
    )
    if (scopeId && generation) searcher.search({ scopeId, generation }, needle, range)
    else searcher.clear()
    return searcher.clear
  }, [scopeId, generation, needle, range, searchKey, setSearch])
  const results = search.key === searchKey ? search.results : []
  return { searchKey, results }
}

interface SessionListingOptions {
  local: ReturnType<typeof useSessionSidebarSelection>['local']
  view: ReturnType<typeof useSessionSidebarSelection>['view']
  directory: ReturnType<typeof useSessionSidebarSelection>['directory']
  pendingDeletes: ReturnType<typeof useSessionSidebarSelection>['pendingDeletes']
  needle: string
  range: 'active' | 'archived' | 'all'
  projectId: string | undefined
  scopeId: string | undefined
  generation: string | undefined
  revealId: string | undefined
  watermarks: Record<string, number>
  setWatermarks: (value: Record<string, number> | ((current: Record<string, number>) => Record<string, number>)) => void
  results: ReturnType<typeof useSessionSearch>['results']
}

const useSessionSidebarListing = ({ local, view, directory, pendingDeletes, needle, range, projectId, scopeId, generation, revealId, watermarks, setWatermarks, results }: SessionListingOptions) => {
  const resultsById = new Map(results.map((result) => [result.id, result]))
  const projectsById = new Map(local?.projects.map((project) => [project.id, project]))
  const hidden = new Set(pendingDeletes.map((entry) => entry.id))
  const entries = (directory?.entries ?? []).filter(
    (entry) =>
      !hidden.has(entry.id) &&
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
  return { resultsById, entriesByProject, projects, raisedWatermarks }
}

const useSessionManagement = ({ scopeId, generation, directory }: Pick<SessionListingOptions, 'scopeId' | 'generation' | 'directory'>) => {
  /** Commit against the displayed directory revision and ignore old-profile responses. */
  const act = async (action: SessionAction): Promise<void> => {
    if (!scopeId || !generation || !directory) throw new Error('会话列表尚未就绪。')
    try {
      const sessions = await desktopClient.manageSession({ scopeId, generation, revision: directory.revision, action })
      if (useLocalView.getState().snapshot?.scopeId !== scopeId || useLocalView.getState().snapshot?.generation !== generation) return
      useWorkbench.setState((saved) => ({
        snapshot: saved.snapshot ? { ...saved.snapshot, sessions } : null,
        titles: Object.fromEntries(sessions.entries.map((entry) => [entry.taskId, entry.title])),
      }))
    } finally {
      if (useLocalView.getState().snapshot?.scopeId === scopeId && useLocalView.getState().snapshot?.generation === generation) void refreshWorkbench({ scopeId, generation })
    }
  }
  return { act }
}

const useSessionSidebarNavigation = ({
  setRevealId,
  setExpanded,
  setQuery,
  setSearchOpen,
  needle,
  setManagementError,
}: Pick<ReturnType<typeof useSessionSidebarUiState>, 'setRevealId' | 'setExpanded' | 'setQuery' | 'setSearchOpen' | 'needle' | 'setManagementError'>) => {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { setOpenMobile } = useSidebar()
  /** Dismiss mobile navigation before showing the selected workspace. */
  const showWorkspace = (): void => {
    setOpenMobile(false)
    void navigate('/', { viewTransition: pathname !== '/' })
  }
  const openProject = async (openConversation = true): Promise<void> => {
    setManagementError('')
    const result = await openProjectFolder({ openConversation })
    if (!result) return
    if (result.notice) setManagementError(result.notice)
    if (result.outcome === 'cancelled' || !result.projectId) return
    setExpanded((saved) => ({ ...saved, [result.projectId!]: true }))
    showWorkspace()
  }
  const openEntry = (entry: SessionEntry, project: string): void => {
    setRevealId(entry.id)
    setExpanded((saved) => ({ ...saved, [project]: true }))
    setQuery('')
    setSearchOpen(false)
    openWorkspaceSession(entry)
    showWorkspace()
    if (needle)
      requestAnimationFrame((): void => {
        const row = document.querySelector(`[data-session-id="${CSS.escape(entry.id)}"]`)
        row?.scrollIntoView({ block: 'nearest' })
        row?.querySelector<HTMLButtonElement>('.session-nav-button')?.focus()
      })
  }
  return { pathname, setOpenMobile, showWorkspace, openEntry, openProject }
}

/** Compose sidebar selection, search, listing, management and navigation state. */
export const useSessionSidebarController = () => {
  const selection = useSessionSidebarSelection()
  const ui = useSessionSidebarUiState()
  const search = useSessionSearch({
    scopeId: selection.scopeId,
    generation: selection.generation,
    needle: ui.needle,
    range: ui.range,
    access: selection.access,
    directory: selection.directory,
    search: ui.search,
    setSearch: ui.setSearch,
  })
  const listing = useSessionSidebarListing({
    local: selection.local,
    view: selection.view,
    directory: selection.directory,
    pendingDeletes: selection.pendingDeletes,
    needle: ui.needle,
    range: ui.range,
    projectId: selection.projectId,
    scopeId: selection.scopeId,
    generation: selection.generation,
    revealId: ui.revealId,
    watermarks: ui.watermarks,
    setWatermarks: ui.setWatermarks,
    results: search.results,
  })
  const management = useSessionManagement({ scopeId: selection.scopeId, generation: selection.generation, directory: selection.directory })
  const navigation = useSessionSidebarNavigation({
    setRevealId: ui.setRevealId,
    setExpanded: ui.setExpanded,
    setQuery: ui.setQuery,
    setSearchOpen: ui.setSearchOpen,
    needle: ui.needle,
    setManagementError: ui.setManagementError,
  })
  const deleteEntry = (entry: SessionEntry): void => {
    const hidden = new Set(usePendingSessionDeletes.getState().pending.map((row) => row.id))
    if (hidden.has(entry.id)) return
    const current = entry.draft ? selection.sessionId === entry.id : !selection.creating && selection.view.selectedTaskId === entry.taskId
    const ordered = (selection.directory?.entries ?? []).filter((row) => row.id !== entry.id && !hidden.has(row.id))
    scheduleSessionDelete(entry)
    if (!current) return
    const next = ordered.find((row) => row.projectId === entry.projectId) ?? ordered[0]
    if (next) navigation.openEntry(next, next.projectId)
    else {
      useWorkspaceShell.setState({ creating: true, sessionId: undefined, draft: '' })
      navigation.showWorkspace()
    }
  }
  return { ...selection, ...ui, ...search, ...listing, ...management, ...navigation, deleteEntry }
}

/** Complete controller state consumed by the session sidebar sections. */
export type SessionSidebarController = ReturnType<typeof useSessionSidebarController>
