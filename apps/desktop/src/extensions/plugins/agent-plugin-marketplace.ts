/**
 * Local Codex-compatible marketplace catalog resolution.
 * Only local marketplace entries are materialized; Git/npm entries stay explicit unsupported diagnostics.
 */
import { lstat, mkdir, readdir, realpath, rename, rm } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { readPackageEntry } from './plugin-package-tree.ts'

export const marketplaceCatalogFiles = ['.agents/plugins/marketplace.json', '.claude-plugin/marketplace.json'] as const
const marketplaceNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export interface ResolvedMarketplacePlugin {
  marketplace: string
  pluginName: string
  root: string
  source: string
  kind: 'local' | 'git'
  gitSha?: string
}

export interface ResolveMarketplaceOptions {
  cacheDirectory?: string
  signal?: AbortSignal
}

const execFileAsync = promisify(execFile)
const gitHardening = [
  '-c',
  'core.symlinks=false',
  '-c',
  'core.autocrlf=false',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'filter.lfs.smudge=',
  '-c',
  'filter.lfs.required=false',
  '-c',
  'submodule.recurse=false',
]

const gitUrl = (value: unknown): string => {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 2048 ||
    value.startsWith('-') ||
    [...value].some((char) => {
      const code = char.charCodeAt(0)
      return code < 32 || code === 127
    })
  )
    throw new Error('Git marketplace 来源 URL 无效')
  if (/^git@[^:]+:/.test(value) || /^(?:https:|ssh:|file:)/.test(value) || value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)) return value
  throw new Error('Git marketplace 仅支持 HTTPS/SSH/file Git 来源、git@ 或绝对本地路径')
}

const gitRef = (value: unknown): string | undefined => {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !/^[A-Za-z0-9._/-]{1,200}$/.test(value) || value.startsWith('-') || value.includes('..')) throw new Error('Git marketplace ref 无效')
  return value
}

const gitSha = (value: unknown): string | undefined => {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !/^[0-9a-fA-F]{40}$/.test(value)) throw new Error('Git marketplace sha 必须是完整 40 位提交')
  return value.toLowerCase()
}

const runGit = async (args: string[], cwd: string, signal?: AbortSignal): Promise<string> => {
  try {
    const result = await execFileAsync('git', args, {
      cwd,
      ...(signal ? { signal } : {}),
      timeout: 120000,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' },
    })
    return result.stdout
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new Error('Git 不可用，无法解析 Git marketplace 来源', { cause: error })
    throw new Error('Git marketplace 解析失败', { cause: error })
  }
}

const gitPluginPath = async (repoRoot: string, path: string | undefined): Promise<string> => {
  if (path === undefined) {
    const stat = await lstat(repoRoot)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Git marketplace plugin path 必须是仓库内的真实目录')
    return repoRoot
  }
  if (typeof path !== 'string' || path.includes('\\') || path.includes('\0') || !path.startsWith('./')) throw new Error('Git marketplace plugin path 必须是 ./ 相对路径')
  const normalized = path.slice(2)
  if (!normalized || normalized.split('/').some((part) => !part || part === '.' || part === '..')) throw new Error('Git marketplace plugin path 无效')
  const pluginRoot = resolve(repoRoot, normalized)
  const rel = relative(repoRoot, pluginRoot)
  if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || rel.startsWith(sep) || isAbsolute(rel)) throw new Error('Git marketplace plugin path 超出仓库目录')
  const stat = await lstat(pluginRoot)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Git marketplace plugin path 必须是仓库内的真实目录')
  return pluginRoot
}

const checkoutGitRepository = async (input: { url: string; ref?: string; sha?: string; sparse?: string; cacheDirectory: string }, signal?: AbortSignal): Promise<{ root: string; sha: string }> => {
  const url = gitUrl(input.url)
  const ref = gitRef(input.ref)
  const sha = gitSha(input.sha)
  if (ref && sha) throw new Error('Git marketplace 来源不能同时指定 ref 与 sha')
  const cacheRoot = resolve(input.cacheDirectory, 'git')
  const urlKey = createHash('sha256')
    .update(`${url}\0${input.sparse ?? ''}`)
    .digest('hex')
    .slice(0, 24)
  if (sha) {
    const existing = join(cacheRoot, urlKey, sha)
    if (
      await lstat(existing).then(
        (stat) => stat.isDirectory() && !stat.isSymbolicLink(),
        () => false,
      )
    )
      return { root: existing, sha }
  }
  const staging = join(cacheRoot, '.staging', randomUUID())
  await mkdir(staging, { recursive: true, mode: 0o700 })
  try {
    if (sha) {
      await runGit(['init', '--quiet'], staging, signal)
      await runGit(['remote', 'add', 'origin', url], staging, signal)
      await runGit(['fetch', '--quiet', '--depth', '1', 'origin', sha], staging, signal)
      if (input.sparse) {
        await runGit(['sparse-checkout', 'set', '--no-cone', `/${input.sparse}/`, '/.agents/', '/.claude-plugin/'], staging, signal)
      }
      await runGit([...gitHardening, 'checkout', '--quiet', '--detach', 'FETCH_HEAD'], staging, signal)
    } else {
      await runGit([...gitHardening, 'clone', '--quiet', '--depth', '1', '--no-checkout', ...(ref ? ['--branch', ref] : []), url, staging], cacheRoot, signal)
      if (input.sparse) {
        await runGit(['sparse-checkout', 'set', '--no-cone', `/${input.sparse}/`, '/.agents/', '/.claude-plugin/'], staging, signal)
      }
      await runGit([...gitHardening, 'checkout', '--quiet', '--detach', 'HEAD'], staging, signal)
      if (signal?.aborted) throw new Error('Git marketplace 解析已取消')
    }
    const resolvedSha = (await runGit(['rev-parse', 'HEAD'], staging, signal)).trim().toLowerCase()
    if (!/^[0-9a-f]{40}$/.test(resolvedSha)) throw new Error('Git marketplace 无法解析提交 SHA')
    if (sha && resolvedSha !== sha) throw new Error('Git marketplace 提交 SHA 校验失败')
    await rm(join(staging, '.git'), { recursive: true, force: true })
    const target = join(cacheRoot, urlKey, resolvedSha)
    await mkdir(resolve(cacheRoot, urlKey), { recursive: true, mode: 0o700 })
    const exists = await lstat(target).then(
      (stat) => stat.isDirectory() && !stat.isSymbolicLink(),
      () => false,
    )
    if (exists) await rm(staging, { recursive: true, force: true })
    else await rename(staging, target)
    return { root: target, sha: resolvedSha }
  } finally {
    await rm(staging, { recursive: true, force: true }).catch((): void => {})
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const containedRelative = (root: string, path: string): string | undefined => {
  if (!path.startsWith('./') || path.includes('\0') || path.startsWith('/') || /^[a-zA-Z]:/.test(path)) return undefined
  const normalized = path.slice(2)
  if (!normalized || normalized.split('/').some((part) => !part || part === '..' || part === '.')) return undefined
  const target = resolve(root, normalized)
  const rel = relative(root, target)
  if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || rel.startsWith(sep)) return undefined
  return target
}

const assertNoSymlinkPath = async (root: string, relativePath: string): Promise<void> => {
  let current = root
  for (const part of relativePath.split('/')) {
    current = resolve(current, part)
    const stat = await lstat(current).catch((): never => {
      throw new Error(`Marketplace 清单路径不可用：${relativePath}`)
    })
    if (stat.isSymbolicLink()) throw new Error(`Marketplace 清单路径不得包含符号链接：${relativePath}`)
  }
}

const readCatalog = async (root: string): Promise<{ file: string; document: Record<string, unknown> } | undefined> => {
  for (const file of marketplaceCatalogFiles) {
    const path = resolve(root, file)
    let stat: Awaited<ReturnType<typeof lstat>>
    try {
      stat = await lstat(path)
    } catch {
      continue
    }
    await assertNoSymlinkPath(root, file)
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`Marketplace 清单不是普通文件：${file}`)
    const read = await readPackageEntry(path, 1024 * 1024, true)
    if (!read.content) throw new Error(`Marketplace 清单不可读：${file}`)
    const raw: unknown = JSON.parse(read.content.toString('utf8'))
    if (!isRecord(raw)) throw new Error('Marketplace 清单必须是对象')
    return { file, document: raw }
  }
  return undefined
}

/** True when the directory exposes a Codex/Claude compatible marketplace catalog. */
export const hasLocalMarketplaceCatalog = async (root: string): Promise<boolean> => (await readCatalog(root)) !== undefined

/** Resolve one local marketplace entry to its physical plugin directory within the marketplace root. */
export const resolveMarketplacePlugin = async (inputRoot: string, pluginName: string, options: ResolveMarketplaceOptions = {}): Promise<ResolvedMarketplacePlugin> => {
  const root = await realpath(inputRoot)
  const catalog = await readCatalog(root)
  if (!catalog) throw new Error('目录不是本地 marketplace（缺少 .agents/plugins/marketplace.json 或 .claude-plugin/marketplace.json）')
  const name = catalog.document.name
  if (typeof name !== 'string' || !marketplaceNamePattern.test(name) || ['local', 'legacy'].includes(name.toLowerCase())) throw new Error('Marketplace name 无效或使用了保留名称 local/legacy')
  const plugins = catalog.document.plugins
  if (!Array.isArray(plugins)) throw new Error('Marketplace 清单缺少 plugins 数组')
  if (plugins.some((value) => !isRecord(value) || typeof value.name !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(value.name))) throw new Error('Marketplace 清单包含无效的插件条目')
  const named = plugins as Record<string, unknown>[]
  const names = named.map((value) => value.name as string)
  if (new Set(names).size !== names.length) throw new Error('Marketplace 清单包含重复的插件 name')
  const entry = named.find((value) => value.name === pluginName)
  if (!entry) throw new Error(`Marketplace ${name} 中没有插件：${pluginName}`)
  const source = entry.source
  if (isRecord(source) && (source.source === 'git-subdir' || source.source === 'url')) {
    if (!options.cacheDirectory) throw new Error('Git marketplace 来源需要插件缓存目录')
    if (source.source === 'git-subdir') {
      if (typeof source.path !== 'string' || !source.path.startsWith('./')) throw new Error(`Marketplace 插件 ${pluginName} 的 git-subdir 需要 ./ 相对 path`)
      const normalized = source.path.slice(2)
      if (source.path.includes('\\') || source.path.includes('\0')) throw new Error(`Marketplace 插件 ${pluginName} 的 git-subdir path 无效`)
      if (!normalized || normalized.split('/').some((part) => !part || part === '.' || part === '..')) throw new Error(`Marketplace 插件 ${pluginName} 的 git-subdir path 无效`)
      const ref = gitRef(source.ref)
      const sha = gitSha(source.sha)
      const repository = await checkoutGitRepository({ url: source.url as string, cacheDirectory: options.cacheDirectory, ...(ref ? { ref } : {}), ...(sha ? { sha } : {}) }, options.signal)
      const pluginRoot = await gitPluginPath(repository.root, source.path)
      return { marketplace: name, pluginName, root: pluginRoot, source: `marketplace:${root}#${pluginName}`, kind: 'git', gitSha: repository.sha }
    }
    if (typeof source.url !== 'string') throw new Error(`Marketplace 插件 ${pluginName} 缺少 Git URL`)
    const ref = gitRef(source.ref)
    const sha = gitSha(source.sha)
    const repository = await checkoutGitRepository({ url: source.url, cacheDirectory: options.cacheDirectory, ...(ref ? { ref } : {}), ...(sha ? { sha } : {}) }, options.signal)
    const pluginRoot = await gitPluginPath(repository.root, undefined)
    return { marketplace: name, pluginName, root: pluginRoot, source: `marketplace:${root}#${pluginName}`, kind: 'git', gitSha: repository.sha }
  }
  let path: string | undefined
  if (typeof source === 'string') {
    if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|git@)/.test(source)) throw new Error(`Marketplace 插件 ${pluginName} 的字符串来源 ${source.slice(0, 80)} 尚未支持；请使用 local 对象或 git-subdir/url 来源`)
    path = source
  } else if (isRecord(source)) {
    if (source.source !== 'local') throw new Error(`Marketplace 插件 ${pluginName} 的来源 ${String(source.source)} 在当前版本尚未支持`)
    if (typeof source.path !== 'string') throw new Error(`Marketplace 插件 ${pluginName} 缺少 source.path`)
    path = source.path
  } else throw new Error(`Marketplace 插件 ${pluginName} 缺少 source`)
  const target = containedRelative(root, path)
  if (!target) throw new Error(`Marketplace 插件 ${pluginName} 的 source.path 必须是根目录内的 ./ 路径`)
  const actual = await realpath(target).catch((): never => {
    throw new Error(`Marketplace 插件目录不存在：${pluginName}`)
  })
  if (actual !== target) throw new Error(`Marketplace 插件目录包含符号链接或真实路径变化：${pluginName}`)
  const stat = await lstat(actual)
  if (!stat.isDirectory()) throw new Error(`Marketplace 插件来源不是目录：${pluginName}`)
  return { marketplace: name, pluginName, root: actual, source: `marketplace:${root}#${pluginName}`, kind: 'local' }
}

export interface GitMarketplaceSource {
  url: string
  ref?: string
  sha?: string
  sparse?: string
  pluginName: string
  canonical: string
}

const gitMarketplacePluginPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/

/** Parse top-level Git marketplace selectors: git:<url>[?ref|sha=...]#<plugin>, git/ssh URL#plugin, or owner/repo[@ref]#plugin. */
export const parseGitMarketplaceSource = (source: string): GitMarketplaceSource | undefined => {
  let url: string
  let pluginName: string
  let ref: string | undefined
  let sha: string | undefined
  let sparse: string | undefined
  if (source.startsWith('git:')) {
    const body = source.slice(4)
    const hash = body.lastIndexOf('#')
    if (hash <= 0 || hash === body.length - 1) throw new Error('Git marketplace 来源格式应为 git:<url>[?ref|sha=...]#<插件名>')
    const location = body.slice(0, hash)
    pluginName = body.slice(hash + 1)
    const query = location.indexOf('?')
    const rawUrl = query >= 0 ? location.slice(0, query) : location
    url = gitUrl(rawUrl)
    if (query >= 0) {
      const params = new URLSearchParams(location.slice(query + 1))
      for (const key of params.keys()) if (key !== 'ref' && key !== 'sha' && key !== 'sparse') throw new Error('Git marketplace 来源仅支持 ref、sha 或 sparse 查询参数')
      ref = gitRef(params.get('ref') ?? undefined)
      sha = gitSha(params.get('sha') ?? undefined)
      if (ref && sha) throw new Error('Git marketplace 来源不能同时指定 ref 与 sha')
      const rawSparse = params.get('sparse') ?? undefined
      if (rawSparse !== undefined) {
        const normalizedSparse = rawSparse.replace(/^[.][\\/]/, '').replace(/[\\/]+$/, '')
        if (!normalizedSparse || normalizedSparse.includes('\\') || normalizedSparse.split('/').some((part) => !part || part === '.' || part === '..') || normalizedSparse.length > 512)
          throw new Error('Git marketplace 来源 sparse 路径无效')
        sparse = normalizedSparse
      }
    }
  } else if (/^(?:https|ssh|file):\/\//.test(source) || /^git@/.test(source)) {
    const hash = source.lastIndexOf('#')
    if (hash <= 0 || hash === source.length - 1) throw new Error('Git marketplace Git URL 来源需要 #<插件名>')
    url = gitUrl(source.slice(0, hash))
    pluginName = source.slice(hash + 1)
  } else if (source.startsWith('/') || /^[A-Za-z]:[\\/]/.test(source)) {
    const hash = source.lastIndexOf('#')
    if (hash <= 0 || hash === source.length - 1) return undefined
    url = gitUrl(source.slice(0, hash))
    pluginName = source.slice(hash + 1)
  } else {
    const shorthand = /^([A-Za-z0-9][A-Za-z0-9_.-]*)\/([A-Za-z0-9][A-Za-z0-9_.-]*)(?:@([^#]+))?#(.+)$/.exec(source)
    if (!shorthand || shorthand[1]!.includes('..') || shorthand[2]!.includes('..')) return undefined
    url = `https://github.com/${shorthand[1]}/${shorthand[2]}.git`
    ref = gitRef(shorthand[3])
    pluginName = shorthand[4]!
  }
  if (!gitMarketplacePluginPattern.test(pluginName)) throw new Error('Git marketplace 来源的插件名无效')
  const query = [ref ? `ref=${encodeURIComponent(ref)}` : sha ? `sha=${sha}` : '', sparse ? `sparse=${encodeURIComponent(sparse)}` : ''].filter(Boolean).join('&')
  const canonical = `git:${url}${query ? `?${query}` : ''}#${pluginName}`
  return { url, pluginName, ...(ref ? { ref } : {}), ...(sha ? { sha } : {}), ...(sparse ? { sparse } : {}), canonical }
}

/** Resolve a top-level Git marketplace selector by cloning the repository at a pinned commit and reading its catalog. */
export const resolveGitMarketplacePlugin = async (source: string, options: ResolveMarketplaceOptions = {}): Promise<ResolvedMarketplacePlugin> => {
  const parsed = parseGitMarketplaceSource(source)
  if (!parsed) throw new Error('Git marketplace 来源无效')
  if (!options.cacheDirectory) throw new Error('Git marketplace 来源需要插件缓存目录')
  const repository = await checkoutGitRepository(
    {
      url: parsed.url,
      cacheDirectory: options.cacheDirectory,
      ...(parsed.ref ? { ref: parsed.ref } : {}),
      ...(parsed.sha ? { sha: parsed.sha } : {}),
      ...(parsed.sparse ? { sparse: parsed.sparse } : {}),
    },
    options.signal,
  )
  const resolved = await resolveMarketplacePlugin(repository.root, parsed.pluginName, options)
  return { ...resolved, source: parsed.canonical, ...(resolved.gitSha || repository.sha ? { gitSha: resolved.gitSha ?? repository.sha } : {}) }
}

/** Remove transient Git checkout caches; installed plugin snapshots live in the immutable plugin cache. */
export const pruneGitMarketplaceCache = async (cacheDirectory: string): Promise<number> => {
  const gitRoot = resolve(cacheDirectory, 'git')
  const entries = await readdir(gitRoot, { withFileTypes: true }).catch((): [] => [])
  let removed = 0
  for (const entry of entries) {
    if (entry.name === '.staging') continue
    await rm(join(gitRoot, entry.name), { recursive: true, force: true })
    removed++
  }
  return removed
}

/** Parse the operator source form `marketplace:<root>#<plugin>` without accepting malformed selectors. */
export const parseMarketplaceSource = (source: string): { root: string; pluginName: string } | undefined => {
  if (!source.startsWith('marketplace:')) return undefined
  const body = source.slice('marketplace:'.length)
  const split = body.lastIndexOf('#')
  if (split <= 0 || split === body.length - 1) throw new Error('Marketplace 来源格式应为 marketplace:<绝对目录>#<插件名>')
  const root = body.slice(0, split)
  const pluginName = body.slice(split + 1)
  if (!isAbsolute(root) || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(pluginName)) throw new Error('Marketplace 来源格式无效')
  return { root, pluginName }
}
