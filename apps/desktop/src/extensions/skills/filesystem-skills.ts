import type { SkillDiagnostic, SkillRoot, SkillSummary } from '@workspace/shared'
import { SkillSummarySchema } from '@workspace/shared/capabilities'
import { createChangeNotifier, parseDto } from '@workspace/shared/common'
import chokidar from 'chokidar'
import { constants, unwatchFile, watchFile, type Stats } from 'node:fs'
import { open, readdir, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { decodeWorkspaceText } from '../../resources/workspace/workspace-fs.ts'
import { containsPath } from '../../storage/path-containment.ts'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import type { SkillCatalog, SkillProvider, SkillRead } from './skill-provider.ts'
import { capabilityHash, type CapabilityRole, type TrustedSkills } from './trusted-skills.ts'

const absent = (error: unknown): boolean => error instanceof Error && 'code' in error && ['ENOENT', 'ENOTDIR'].includes(String(error.code))
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 1000)
const booleanField = (data: Record<string, unknown>, key: string): boolean | undefined => {
  if (!Object.hasOwn(data, key)) return undefined
  const value = data[key]
  if (typeof value === 'boolean') return value
  if (value === 1 || value === '1') return true
  if (value === 0 || value === '0') return false
  if (typeof value === 'string') {
    if (['true', 'yes', 'on'].includes(value.toLowerCase())) return true
    if (['false', 'no', 'off'].includes(value.toLowerCase())) return false
  }
  throw new Error(`${key} 必须是布尔值`)
}

/** Parse the pinned DSH frontmatter grammar. Metadata never changes execution authority. */
const parseSkill = (raw: string): { metadata: Omit<SkillSummary, 'hash' | 'source'>; body: string } => {
  const match = raw.match(/^---\r?\n([\s\S]*?)^---\r?$(?:\n|$)/m)
  if (!match || match.index !== 0) throw new Error('需要 YAML frontmatter')
  const data: unknown = parseYaml(match[1]!)
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('frontmatter 必须是对象')
  const fields = data as Record<string, unknown>
  for (const key of ['disableModelInvocation', 'modelInvocable', 'userInvocable']) if (Object.hasOwn(fields, key)) throw new Error(`不支持调用字段 ${key}`)
  if (typeof fields.name !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(fields.name)) throw new Error('name 必须为小写字母、数字及连字符')
  if (typeof fields.description !== 'string' || !fields.description.length) throw new Error('需要 description')
  const metadata = {
    name: fields.name,
    description: fields.description,
    version: fields.metadata && typeof fields.metadata === 'object' && 'version' in fields.metadata && typeof fields.metadata.version === 'string' ? fields.metadata.version : 'local',
    available: true,
    reason: '',
    invocation: { modelInvocable: booleanField(fields, 'disable-model-invocation') !== true, userInvocable: booleanField(fields, 'user-invocable') !== false },
    ...(typeof fields.whenToUse === 'string' && fields.whenToUse ? { whenToUse: fields.whenToUse } : {}),
  }
  return { metadata, body: raw.slice(match[0].length).trim() }
}

/** A selected root grants text reads inside its real path, never script execution or other tool authority. */
const readText = async (root: string, path: string, base: string, signal?: AbortSignal): Promise<{ path: string; text: string }> => {
  signal?.throwIfAborted()
  if ((await realpath(root)) !== root) throw new Error('Skill 根真实路径已变化，请重新选择')
  const target = await realpath(path)
  if (!containsPath(root, target) || !containsPath(base, target)) throw new Error('Skill 引用超出已授权读取范围')
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.size > 65536) throw new ToolExecutionError('SKILL_INVALID_RESOURCE', 'Skill 资源必须是 64 KiB 以内的普通文本文件')
    signal?.throwIfAborted()
    const buffer = Buffer.alloc(65537)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const bytes = buffer.subarray(0, bytesRead)
    const after = await handle.stat()
    signal?.throwIfAborted()
    if (
      bytes.length > 65536 ||
      bytes.length !== before.size ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      before.ctimeMs !== after.ctimeMs ||
      (await realpath(path)) !== target ||
      (await realpath(root)) !== root
    )
      throw new Error('Skill 资源在读取期间变化，请重试')
    return { path: target, text: decodeWorkspaceText(bytes, target) }
  } finally {
    await handle.close()
  }
}

export interface FilesystemSkills {
  configure: (roots: SkillRoot[]) => Promise<void>
  catalog: (projectId?: string, signal?: AbortSignal, refresh?: boolean) => Promise<SkillCatalog>
  provider: (projectId: string, builtin: TrustedSkills) => SkillProvider
  invalidate: () => void
  subscribe: (listener: () => void) => () => void
  dispose: () => Promise<void>
}

/** One profile owns selected roots, confirmed catalogs and all watcher handles. Failed observations are never cached. */
const providers = new Set<FilesystemSkills>()
export const disposeFilesystemSkills = async (): Promise<void> => {
  await Promise.all([...providers].map((provider) => provider.dispose()))
}

export const createFilesystemSkills = (initial: SkillRoot[] = []): FilesystemSkills => {
  let roots = structuredClone(initial)
  let revision = 0
  let closed = false
  const cache = new Map<string, SkillCatalog>()
  const listeners = createChangeNotifier()
  const watchers = new Map<string, { close: () => Promise<void>; failed: boolean }>()
  const watchErrors = new Map<string, SkillDiagnostic>()
  const invalidate = (): void => {
    if (closed) return
    revision++
    cache.clear()
    listeners.notify()
  }
  const eligible = (projectId?: string): SkillRoot[] => roots.filter((root) => root.enabled && (root.scope === 'user' || root.projectId === projectId))
  const ensureWatcher = async (root: SkillRoot, signal?: AbortSignal): Promise<void> => {
    const previous = watchers.get(root.id)
    if (previous && !previous.failed) return
    if (previous) await previous.close()
    if (closed || !roots.includes(root)) return
    let watcher: ReturnType<typeof chokidar.watch> | undefined
    let finishOpening = (): void => {}
    const state = {
      failed: false,
      close: async (): Promise<void> => {
        unwatchFile(root.path, changed)
        finishOpening()
        try {
          await watcher?.close()
        } finally {
          // Chokidar can finish a pending stat after close removes its error listeners.
          watcher?.on('error', (): void => {})
        }
      },
    }
    const changed = (current: Stats, previous: Stats): void => {
      if (current.dev === previous.dev && current.ino === previous.ino && current.mtimeMs === previous.mtimeMs && current.ctimeMs === previous.ctimeMs && current.mode === previous.mode) return
      if (closed || watchers.get(root.id) !== state) return
      state.failed = true
      invalidate()
    }
    watchers.set(root.id, state)
    watchErrors.delete(root.id)
    // Stat polling also notices missing roots, replacement and recreation without watching unrelated ancestors.
    watchFile(root.path, { persistent: false, interval: 250 }, changed)
    try {
      const info = await stat(root.path)
      if (!info.isDirectory()) return
      if (closed || watchers.get(root.id) !== state) return
      watcher = chokidar.watch(root.path, { persistent: false, ignoreInitial: true, depth: 2, followSymlinks: true, awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 100 } })
      watcher.on('all', () => {
        if (!closed && watchers.get(root.id) === state) invalidate()
      })
      watcher.on('error', (error: unknown) => {
        if (closed || watchers.get(root.id) !== state) return
        watchErrors.set(root.id, { rootId: root.id, path: root.path, kind: 'watch', message: message(error) })
        state.failed = true
        invalidate()
      })
      await new Promise<void>((done, reject) => {
        const abort = (): void => {
          signal?.removeEventListener('abort', abort)
          reject(signal?.reason)
        }
        finishOpening = (): void => {
          signal?.removeEventListener('abort', abort)
          done()
        }
        signal?.addEventListener('abort', abort, { once: true })
        watcher!.once('ready', finishOpening)
        watcher!.once('error', finishOpening)
        if (signal?.aborted) abort()
      })
    } catch (error: unknown) {
      signal?.throwIfAborted()
      if (absent(error)) return
      state.failed = true
      watchErrors.set(root.id, { rootId: root.id, path: root.path, kind: 'watch', message: message(error) })
    }
  }
  const catalog = async (projectId?: string, signal?: AbortSignal, refresh = false): Promise<SkillCatalog> => {
    signal?.throwIfAborted()
    if (closed) throw new Error('Skill provider 已释放')
    const cached = cache.get(projectId ?? '')
    if (cached && !refresh) return structuredClone(cached)
    const started = revision
    const found = new Map<string, SkillSummary>()
    const diagnostics: SkillDiagnostic[] = []
    let complete = true
    const selected = eligible(projectId).toSorted((left, right) => Number(left.scope === 'user') - Number(right.scope === 'user'))
    for (const root of selected) {
      signal?.throwIfAborted()
      await ensureWatcher(root, signal)
      signal?.throwIfAborted()
      const watcherError = watchErrors.get(root.id)
      if (watcherError) {
        diagnostics.push(watcherError)
        complete = false
      }
      try {
        if ((await realpath(root.path)) !== root.path) throw new Error('Skill 根真实路径已变化，请重新选择')
        const entries = (await readdir(root.path, { withFileTypes: true })).sort((left, right) => left.name.localeCompare(right.name))
        const discovered: SkillSummary[] = []
        for (const entry of entries) {
          signal?.throwIfAborted()
          const entryPath = join(root.path, entry.name)
          const info = entry.isSymbolicLink()
            ? await stat(entryPath).catch((error: unknown) => {
                signal?.throwIfAborted()
                if (absent(error)) return undefined
                throw error
              })
            : entry
          if (!info) continue
          const file = info.isDirectory() ? join(entryPath, 'SKILL.md') : info.isFile() && entry.name.endsWith('.md') ? entryPath : undefined
          if (!file) continue
          let raw: Awaited<ReturnType<typeof readText>>
          try {
            raw = await readText(root.path, file, root.path, signal)
          } catch (error: unknown) {
            signal?.throwIfAborted()
            if (absent(error)) continue
            if (error instanceof ToolExecutionError && ['FS_NOT_TEXT', 'SKILL_INVALID_RESOURCE'].includes(error.code)) {
              diagnostics.push({ rootId: root.id, path: file, kind: 'invalid', message: message(error) })
              continue
            }
            throw error
          }
          try {
            const { metadata } = parseSkill(raw.text)
            const base = info.isDirectory() ? dirname(raw.path) : root.path
            const source = { provider: 'filesystem' as const, rootId: root.id, scope: root.scope, root: root.path, path: raw.path, base }
            discovered.push(parseDto(SkillSummarySchema, { ...metadata, source, hash: capabilityHash(JSON.stringify({ ...metadata, source })) }))
          } catch (error: unknown) {
            diagnostics.push({ rootId: root.id, path: file, kind: 'invalid', message: message(error) })
          }
        }
        discovered.forEach((skill) => {
          if (!found.has(skill.name)) found.set(skill.name, skill)
        })
      } catch (error: unknown) {
        signal?.throwIfAborted()
        if (absent(error)) continue
        complete = false
        diagnostics.push({ rootId: root.id, path: root.path, kind: 'io', message: message(error) })
      }
    }
    signal?.throwIfAborted()
    if (closed) throw new Error('Skill provider 已释放')
    const result = { skills: [...found.values()].toSorted((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)), complete: complete && started === revision, diagnostics }
    if (result.complete) cache.set(projectId ?? '', result)
    return structuredClone(result)
  }
  const provider: FilesystemSkills = {
    catalog,
    invalidate,
    subscribe: listeners.subscribe,
    configure: async (next) => {
      roots = structuredClone(next)
      invalidate()
      const previous = [...watchers.values()]
      watchers.clear()
      watchErrors.clear()
      await Promise.all(previous.map((watcher) => watcher.close()))
    },
    dispose: async () => {
      closed = true
      providers.delete(provider)
      cache.clear()
      listeners.clear()
      const previous = [...watchers.values()]
      watchers.clear()
      watchErrors.clear()
      await Promise.all(previous.map((watcher) => watcher.close()))
    },
    provider: (projectId, builtin) => {
      let observation: SkillCatalog = { skills: [], complete: true, diagnostics: [] }
      const merged = (role: CapabilityRole): SkillSummary[] => {
        const values = new Map(builtin.summaries(role).map((skill) => [skill.name, skill]))
        observation.skills.forEach((skill) => {
          if (!values.has(skill.name) || skill.source?.scope === 'workspace') values.set(skill.name, skill)
        })
        return [...values.values()].toSorted((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
      }
      return {
        isWithdrawn: builtin.isWithdrawn,
        observe: async (signal) => {
          observation = await catalog(projectId, signal)
          return { ...observation, skills: merged('main') }
        },
        summaries: (role) => merged(role).filter((skill) => skill.invocation?.modelInvocable !== false),
        read: async (role, name, file = 'SKILL.md', invocation = 'model', signal): Promise<SkillRead> => {
          observation = await catalog(projectId, signal)
          const skill = merged(role).find((entry) => entry.name === name)
          if (!skill || skill.invocation?.[invocation === 'model' ? 'modelInvocable' : 'userInvocable'] === false) throw new Error('Skill 不存在或不允许当前调用方式')
          if (!skill.source) return builtin.read(role, name, file)
          const source = skill.source
          if (isAbsolute(file)) throw new Error('Skill 引用必须是相对路径')
          const root = eligible(projectId).find((root) => root.id === source.rootId && root.path === source.root)
          if (!root) throw new Error('Skill 根授权已撤销')
          const loaded = await readText(root.path, source.path, source.base, signal)
          const parsed = parseSkill(loaded.text)
          if (parsed.metadata.name !== name || parsed.metadata.invocation?.[invocation === 'model' ? 'modelInvocable' : 'userInvocable'] === false) throw new Error('Skill 调用策略已变化')
          const resource = file === 'SKILL.md' ? loaded : await readText(root.path, resolve(source.base, file), source.base, signal)
          signal?.throwIfAborted()
          if (closed || !roots.includes(root)) throw new Error('Skill 根授权已撤销')
          const text = file === 'SKILL.md' ? parsed.body : resource.text
          const references = [...new Set([...text.matchAll(/\]\((?![a-z][a-z0-9+.-]*:|#)([^)\n]+)\)/gi)].map((match) => match[1]!.split('#')[0]!).filter(Boolean))]
          return { summary: parseDto(SkillSummarySchema, { ...skill, ...parsed.metadata, hash: capabilityHash(resource.text), source: { ...source, path: resource.path } }), file, text, references }
        },
      }
    },
  }
  providers.add(provider)
  return provider
}
