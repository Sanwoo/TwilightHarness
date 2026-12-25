/** Search palette row projection and search-state summary, shared by the palette dialog and its view. */
import type { SessionEntry } from '@workspace/shared/sessions'
import type { SessionSidebarController } from './workspace-sidebar-state.ts'

export type SearchScope = 'all' | 'sessions' | 'projects'

export const scopeOptions: readonly { value: SearchScope; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'sessions', label: '会话' },
  { value: 'projects', label: '项目' },
]

export interface SessionRow {
  kind: 'session'
  index: number
  entry: SessionEntry
  meta: string
  snippet: string
}

export interface ProjectRow {
  kind: 'project'
  index: number
  projectId: string
  title: string
  meta: string
  path: string
}

export type PaletteRow = SessionRow | ProjectRow

/** Stable shadcn Command item value that also identifies the row across list updates. */
export const paletteRowValue = (row: PaletteRow): string => (row.kind === 'session' ? `session:${row.entry.id}` : `project:${row.projectId}`)

const sessionMeta = (entry: SessionEntry, projectName: string): string => [projectName, entry.status, entry.archived ? '已归档' : ''].filter((value): value is string => Boolean(value)).join(' · ')

export const buildPaletteRows = (controller: SessionSidebarController, scope: SearchScope): { sessionRows: SessionRow[]; projectRows: ProjectRow[]; rows: PaletteRow[] } => {
  const projects = controller.local?.projects ?? []
  const hidden = new Set(controller.pendingDeletes.map((entry) => entry.id))
  const range = controller.range
  const eligibleEntries = (controller.directory?.entries ?? []).filter((entry) => !hidden.has(entry.id) && (range === 'all' || entry.archived === (range === 'archived')))
  const projectNames = projects.reduce((names, project) => (names.has(project.id) ? names : names.set(project.id, project.name)), new Map<string, string>())
  const projectName = (projectId: string): string => projectNames.get(projectId) ?? '未知项目'
  const needle = controller.needle
  const sessionMatches = needle
    ? eligibleEntries.filter((entry) => `${entry.title} ${projectName(entry.projectId)}`.toLocaleLowerCase().includes(needle) || controller.resultsById.has(entry.id))
    : eligibleEntries
  const matchedProjects = new Set(sessionMatches.map((entry) => entry.projectId))
  const projectMatches = projects.filter((project) => !needle || `${project.name} ${project.folder?.path ?? ''}`.toLocaleLowerCase().includes(needle) || matchedProjects.has(project.id))
  const sessionEntries = scope === 'projects' ? [] : sessionMatches
  const projectEntries = scope === 'sessions' ? [] : projectMatches
  const sessionCounts = eligibleEntries.reduce((counts, entry) => counts.set(entry.projectId, (counts.get(entry.projectId) ?? 0) + 1), new Map<string, number>())
  const sessionRows: SessionRow[] = sessionEntries.map((entry, index) => ({
    kind: 'session',
    index,
    entry,
    meta: sessionMeta(entry, projectName(entry.projectId)),
    snippet: controller.resultsById.get(entry.id)?.snippet ?? '',
  }))
  const projectRows: ProjectRow[] = projectEntries.map((project, position) => ({
    kind: 'project',
    index: sessionRows.length + position,
    projectId: project.id,
    title: project.name,
    meta: `${sessionCounts.get(project.id) ?? 0} 个会话`,
    path: project.folder?.path ?? '未关联文件夹',
  }))
  return { sessionRows, projectRows, rows: [...sessionRows, ...projectRows] }
}

export const paletteSummary = (controller: SessionSidebarController, count: number): string => {
  if (!controller.needle) return count ? `${count} 个结果` : ''
  if (controller.search.busy) return '正在检索正文…'
  const bodyCount = controller.results.length
  return [
    count ? `${count} 个结果` : '',
    bodyCount ? `正文匹配 ${bodyCount} 项` : '',
    controller.search.unavailable ? `${controller.search.unavailable} 项正文不可访问` : '',
    controller.search.limited ? '请缩小查询' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
