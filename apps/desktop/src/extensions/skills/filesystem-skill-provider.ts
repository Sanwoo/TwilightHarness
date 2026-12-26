/**
 * Filesystem skill provider facade: settings of selected roots, catalog cache and resource reads.
 * Selected roots authorize text reads inside their real paths only; closing revokes cached observations.
 */
import { type SkillRoot, type SkillSummary, SkillSummarySchema } from '@workspace/shared/capabilities'
import { createChangeNotifier, parseDto, type ChangeNotifier } from '@workspace/shared/common'
import { isAbsolute, resolve } from 'node:path'
import type { SkillCatalog, SkillProvider, SkillRead } from './skill-provider.ts'
import { readSkillCatalog, type SkillCatalogContext } from './filesystem-skill-catalog.ts'
import { parseSkill, readSkillText } from './filesystem-skill-parse.ts'
import { createSkillWatchers, type SkillWatchers } from './filesystem-skill-watchers.ts'
import { capabilityHash, type CapabilityRole, type TrustedSkills } from './trusted-skills.ts'
import type { FilesystemSkills } from './filesystem-skills.ts'

interface FilesystemSkillsState {
  roots: SkillRoot[]
  revision: number
  closed: boolean
  cache: Map<string, SkillCatalog>
  listeners: ChangeNotifier
  watchers: SkillWatchers
}

interface ObservationHolder {
  current: SkillCatalog
}

const compareSkillNames = (left: SkillSummary, right: SkillSummary): number => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)
const eligibleRoots = (state: FilesystemSkillsState, projectId?: string): SkillRoot[] => state.roots.filter((root) => root.enabled && (root.scope === 'user' || root.projectId === projectId))

const invalidateSkills = (state: FilesystemSkillsState): void => {
  if (state.closed) return
  state.revision++
  state.cache.clear()
  state.listeners.notify()
}

const createSkillsState = (initial: SkillRoot[]): FilesystemSkillsState => {
  const state: FilesystemSkillsState = {
    roots: structuredClone(initial),
    revision: 0,
    closed: false,
    cache: new Map(),
    listeners: createChangeNotifier(),
    watchers: createSkillWatchers({ isClosed: () => state.closed, isSelected: (root) => state.roots.includes(root), invalidate: () => invalidateSkills(state) }),
  }
  return state
}

const catalogContext = (state: FilesystemSkillsState): SkillCatalogContext => ({
  isClosed: () => state.closed,
  revision: () => state.revision,
  eligible: (projectId) => eligibleRoots(state, projectId),
  cache: state.cache,
  ensureWatcher: (root, signal) => state.watchers.ensureWatcher(root, signal),
  watcherError: (rootId) => state.watchers.errorFor(rootId),
})

const mergeSkillSummaries = (observation: SkillCatalog, builtin: TrustedSkills, role: CapabilityRole): SkillSummary[] => {
  const values = new Map(builtin.summaries(role).map((skill) => [skill.name, skill]))
  observation.skills.forEach((skill) => {
    // User/workspace skills always outrank plugin-owned skills; builtin skills still outrank ordinary user roots.
    if (!values.has(skill.name) || skill.source?.scope === 'workspace' || builtin.isPluginSkill(skill.name)) values.set(skill.name, skill)
  })
  return [...values.values()].toSorted(compareSkillNames)
}

const readProviderSkill = async (
  state: FilesystemSkillsState,
  catalog: (projectId?: string, signal?: AbortSignal) => Promise<SkillCatalog>,
  projectId: string,
  builtin: TrustedSkills,
  holder: ObservationHolder,
  role: CapabilityRole,
  name: string,
  file: string,
  invocation: 'model' | 'user',
  signal?: AbortSignal,
): Promise<SkillRead> => {
  holder.current = await catalog(projectId, signal)
  const skill = mergeSkillSummaries(holder.current, builtin, role).find((entry) => entry.name === name)
  const invocationKey = invocation === 'model' ? 'modelInvocable' : 'userInvocable'
  if (!skill || skill.invocation?.[invocationKey] === false) throw new Error('Skill 不存在或不允许当前调用方式')
  if (!skill.source) return builtin.read(role, name, file)
  const source = skill.source
  if (isAbsolute(file)) throw new Error('Skill 引用必须是相对路径')
  const root = eligibleRoots(state, projectId).find((candidate) => candidate.id === source.rootId && candidate.path === source.root)
  if (!root) throw new Error('Skill 根授权已撤销')
  const loaded = await readSkillText(root.path, source.path, source.base, signal)
  const parsed = parseSkill(loaded.text)
  if (parsed.metadata.name !== name || parsed.metadata.invocation?.[invocationKey] === false) throw new Error('Skill 调用策略已变化')
  const resource = file === 'SKILL.md' ? loaded : await readSkillText(root.path, resolve(source.base, file), source.base, signal)
  signal?.throwIfAborted()
  if (state.closed || !state.roots.includes(root)) throw new Error('Skill 根授权已撤销')
  const text = file === 'SKILL.md' ? parsed.body : resource.text
  const references = [...new Set([...text.matchAll(/\]\((?![a-z][a-z0-9+.-]*:|#)([^)\n]+)\)/gi)].map((match) => match[1]!.split('#')[0]!).filter(Boolean))]
  return {
    summary: parseDto(SkillSummarySchema, { ...skill, ...parsed.metadata, hash: capabilityHash(resource.text), source: { ...source, path: resource.path } }),
    file,
    text,
    references,
  }
}

const createSkillProviderView = (
  state: FilesystemSkillsState,
  catalog: (projectId?: string, signal?: AbortSignal) => Promise<SkillCatalog>,
  projectId: string,
  builtin: TrustedSkills,
): SkillProvider => {
  const holder: ObservationHolder = { current: { skills: [], complete: true, diagnostics: [] } }
  return {
    isWithdrawn: builtin.isWithdrawn,
    observe: async (signal) => {
      holder.current = await catalog(projectId, signal)
      return { ...holder.current, skills: mergeSkillSummaries(holder.current, builtin, 'main') }
    },
    summaries: (role) => mergeSkillSummaries(holder.current, builtin, role).filter((skill) => skill.invocation?.modelInvocable !== false),
    read: (role, name, file = 'SKILL.md', invocation = 'model', signal) => readProviderSkill(state, catalog, projectId, builtin, holder, role, name, file, invocation, signal),
  }
}

/** Create one provider instance whose roots, cache and watcher handles share a single lifetime. */
export const createFilesystemSkillProvider = (initial: SkillRoot[] = [], onDispose: (provider: FilesystemSkills) => void): FilesystemSkills => {
  const state = createSkillsState(initial)
  const catalog: FilesystemSkills['catalog'] = (projectId, signal, refresh) => readSkillCatalog(catalogContext(state), projectId, signal, refresh)
  const surface: FilesystemSkills = {
    catalog,
    invalidate: () => invalidateSkills(state),
    subscribe: state.listeners.subscribe,
    configure: async (next) => {
      state.roots = structuredClone(next)
      invalidateSkills(state)
      await state.watchers.closeAll()
    },
    dispose: async () => {
      state.closed = true
      onDispose(surface)
      state.cache.clear()
      state.listeners.clear()
      await state.watchers.closeAll()
    },
    provider: (projectId, builtin) => createSkillProviderView(state, catalog, projectId, builtin),
  }
  return surface
}
