/**
 * Filesystem skill catalog discovery, validation and complete-observation caching.
 * Failed observations are never cached; partial root failures remain explicit diagnostics.
 */
import { type SkillDiagnostic, type SkillRoot, type SkillSummary, SkillSummarySchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import type { Dirent, Stats } from 'node:fs'
import { readdir, realpath, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import type { SkillCatalog } from './skill-provider.ts'
import { isAbsentSkillError, parseSkill, readSkillText, skillErrorMessage } from './filesystem-skill-parse.ts'
import { capabilityHash } from './trusted-skills.ts'

/** Catalog reader dependencies bound to one filesystem skill provider instance. */
export interface SkillCatalogContext {
  isClosed: () => boolean
  revision: () => number
  eligible: (projectId?: string) => SkillRoot[]
  cache: Map<string, SkillCatalog>
  ensureWatcher: (root: SkillRoot, signal?: AbortSignal) => Promise<void>
  watcherError: (rootId: string) => SkillDiagnostic | undefined
}

interface ResolvedSkillEntry {
  info: Dirent | Stats
  file: string
}

const compareSkillNames = (left: SkillSummary, right: SkillSummary): number => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)

const resolveSkillEntry = async (entry: Dirent, entryPath: string, signal?: AbortSignal): Promise<ResolvedSkillEntry | undefined> => {
  const info = entry.isSymbolicLink()
    ? await stat(entryPath).catch((error: unknown) => {
        signal?.throwIfAborted()
        if (isAbsentSkillError(error)) return undefined
        throw error
      })
    : entry
  if (!info) return undefined
  const file = info.isDirectory() ? join(entryPath, 'SKILL.md') : info.isFile() && entry.name.endsWith('.md') ? entryPath : undefined
  return file ? { info, file } : undefined
}

const readSkillEntry = async (root: SkillRoot, entry: Dirent, diagnostics: SkillDiagnostic[], signal?: AbortSignal): Promise<SkillSummary | undefined> => {
  const entryPath = join(root.path, entry.name)
  const resolved = await resolveSkillEntry(entry, entryPath, signal)
  if (!resolved) return undefined
  let raw: Awaited<ReturnType<typeof readSkillText>>
  try {
    raw = await readSkillText(root.path, resolved.file, root.path, signal)
  } catch (error: unknown) {
    signal?.throwIfAborted()
    if (isAbsentSkillError(error)) return undefined
    if (error instanceof ToolExecutionError && ['FS_NOT_TEXT', 'SKILL_INVALID_RESOURCE'].includes(error.code)) {
      diagnostics.push({ rootId: root.id, path: resolved.file, kind: 'invalid', message: skillErrorMessage(error) })
      return undefined
    }
    throw error
  }
  try {
    const { metadata } = parseSkill(raw.text)
    const base = resolved.info.isDirectory() ? dirname(raw.path) : root.path
    const source = { provider: 'filesystem' as const, rootId: root.id, scope: root.scope, root: root.path, path: raw.path, base }
    return parseDto(SkillSummarySchema, { ...metadata, source, hash: capabilityHash(JSON.stringify({ ...metadata, source })) })
  } catch (error: unknown) {
    diagnostics.push({ rootId: root.id, path: resolved.file, kind: 'invalid', message: skillErrorMessage(error) })
    return undefined
  }
}

const scanSkillRoot = async (root: SkillRoot, signal: AbortSignal | undefined, diagnostics: SkillDiagnostic[]): Promise<{ complete: boolean; discovered: SkillSummary[] }> => {
  try {
    if ((await realpath(root.path)) !== root.path) throw new Error('Skill 根真实路径已变化，请重新选择')
    const entries = (await readdir(root.path, { withFileTypes: true })).sort((left, right) => left.name.localeCompare(right.name))
    const discovered: SkillSummary[] = []
    for (const entry of entries) {
      signal?.throwIfAborted()
      const skill = await readSkillEntry(root, entry, diagnostics, signal)
      if (skill) discovered.push(skill)
    }
    return { complete: true, discovered }
  } catch (error: unknown) {
    signal?.throwIfAborted()
    if (isAbsentSkillError(error)) return { complete: true, discovered: [] }
    diagnostics.push({ rootId: root.id, path: root.path, kind: 'io', message: skillErrorMessage(error) })
    return { complete: false, discovered: [] }
  }
}

const collectSkillCatalog = async (
  context: SkillCatalogContext,
  projectId: string | undefined,
  signal: AbortSignal | undefined,
): Promise<{ found: Map<string, SkillSummary>; diagnostics: SkillDiagnostic[]; complete: boolean }> => {
  const found = new Map<string, SkillSummary>()
  const diagnostics: SkillDiagnostic[] = []
  let complete = true
  const selected = context.eligible(projectId).toSorted((left, right) => Number(left.scope === 'user') - Number(right.scope === 'user'))
  for (const root of selected) {
    signal?.throwIfAborted()
    await context.ensureWatcher(root, signal)
    signal?.throwIfAborted()
    const watcherError = context.watcherError(root.id)
    if (watcherError) {
      diagnostics.push(watcherError)
      complete = false
    }
    const scan = await scanSkillRoot(root, signal, diagnostics)
    if (!scan.complete) complete = false
    scan.discovered.forEach((skill) => {
      if (!found.has(skill.name)) found.set(skill.name, skill)
    })
  }
  return { found, diagnostics, complete }
}

/** Read a cached or freshly discovered skill catalog with abort and close checks at every boundary. */
export const readSkillCatalog = async (context: SkillCatalogContext, projectId?: string, signal?: AbortSignal, refresh = false): Promise<SkillCatalog> => {
  signal?.throwIfAborted()
  if (context.isClosed()) throw new Error('Skill provider 已释放')
  const cached = context.cache.get(projectId ?? '')
  if (cached && !refresh) return structuredClone(cached)
  const started = context.revision()
  const { found, diagnostics, complete } = await collectSkillCatalog(context, projectId, signal)
  signal?.throwIfAborted()
  if (context.isClosed()) throw new Error('Skill provider 已释放')
  const result = { skills: [...found.values()].toSorted(compareSkillNames), complete: complete && started === context.revision(), diagnostics }
  if (result.complete) context.cache.set(projectId ?? '', result)
  return structuredClone(result)
}
