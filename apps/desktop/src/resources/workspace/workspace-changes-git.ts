import { containsPath } from '../../storage/path-containment.ts'
import { execFile } from 'node:child_process'
import { copyFile, lstat, mkdir, mkdtemp, open, rm } from 'node:fs/promises'
import { delimiter, join, relative, resolve } from 'node:path'
import { executablePath, systemPath } from '../../platform/sandbox/sandbox.ts'
import { missingFile } from './workspace-fs.ts'

const maxOutputBytes = 8 * 1024 * 1024
export const changeFileBytes = 2 * 1024 * 1024
export interface ChangeBlob {
  oid: string
  bytes: number
  mode: string
}
export interface ChangeTree {
  oid: string
  files: Map<string, ChangeBlob>
  links: Set<string>
  issues: Map<string, string>
  warning: string
}
export interface GitChange {
  path: string
  added: number
  deleted: number
  binary: boolean
}
export interface WorkspaceChangesGit {
  root: string
  snapshot: () => Promise<ChangeTree>
  changes: (before: ChangeTree, after: ChangeTree) => Promise<GitChange[]>
  ignored: (paths: readonly string[]) => Promise<Set<string>>
  text: (blob: ChangeBlob) => Promise<string>
  diff: (before: ChangeTree, after: ChangeTree, path: string) => Promise<string>
}

interface GitRunResult {
  stdout: string
  stderr: string
  code: number
}
type GitRun = (args: string[], directory?: string, extra?: Record<string, string>, allowed?: number[], input?: string) => Promise<GitRunResult>

const createGitEnvironment = (): Record<string, string> => {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && !entry[0].startsWith('GIT_')))
  Object.assign(env, { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_CONFIG_COUNT: '0', LC_ALL: 'C' })
  return env
}

const verifyMacGitExecutable = async (executable: string, signal: AbortSignal): Promise<void> => {
  if (process.platform === 'darwin' && executable === '/usr/bin/git')
    await new Promise<void>((accept, reject) => execFile('/usr/bin/xcode-select', ['-p'], { timeout: 5000, signal }, (error) => (error ? reject(new Error('Git 开发工具不可用')) : accept())))
}

const createGitCommand = (executable: string, cwd: string, config: string[], env: Record<string, string>, signal: AbortSignal): GitRun => {
  return (args, directory = cwd, extra = {}, allowed = [0], input) =>
    new Promise((accept, reject) => {
      const child = execFile(
        executable,
        [...config, ...args],
        { cwd: directory, env: { ...env, ...extra }, encoding: 'utf8', timeout: 30000, maxBuffer: maxOutputBytes, signal, windowsHide: true },
        (error, stdout, stderr) => {
          const code = error && typeof error.code === 'number' ? error.code : error ? -1 : 0
          if (!allowed.includes(code)) reject(new Error(`Git ${args[0]}：${(stderr || error?.message || `exit ${code}`).trim().slice(0, 1500)}`))
          else accept({ stdout, stderr, code })
        },
      )
      child.stdin?.on('error', reject)
      child.stdin?.end(input)
    })
}

const locateGitRepository = async (run: GitRun, cwd: string): Promise<{ root: string; repositoryObjects: string; repositoryIndex: string } | null> => {
  const found = await run(['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-path', 'objects', '--git-path', 'index'], cwd, {}, [0, 128])
  if (found.code === 128 && /not a git repository/iu.test(found.stderr)) return null
  if (found.code !== 0) throw new Error(found.stderr.trim().slice(0, 1500))
  const [root, , repositoryObjects, repositoryIndex] = found.stdout
    .trimEnd()
    .split('\n')
    .map((path) => resolve(cwd, path))
  if (!root || !repositoryObjects || !repositoryIndex) throw new Error('Git 工作区定位结果不完整')
  return { root, repositoryObjects, repositoryIndex }
}

const disableGitFilters = async (run: GitRun, root: string, config: string[]): Promise<void> => {
  // Disabling each configured filter prevents clean/process drivers (including LFS) from writing into the user's Git directory.
  const filters = await run(['config', '--name-only', '--get-regexp', String.raw`^filter\..*\.(clean|process|required)$`], root, {}, [0, 1])
  new Set(
    filters.stdout
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((key) => key.slice(0, key.lastIndexOf('.'))),
  ).forEach((filter) => config.push('-c', `${filter}.clean=`, '-c', `${filter}.process=`, '-c', `${filter}.required=false`))
}

const initializeGitObjectDirectory = async (scratch: string, repositoryObjects: string, env: Record<string, string>): Promise<void> => {
  const objects = join(scratch, 'objects')
  await mkdir(objects)
  Object.assign(env, { GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(repositoryObjects) })
}

const snapshotWorkspaceChanges = async (run: GitRun, root: string, scratch: string, excludeRoot: string, repositoryIndex: string): Promise<ChangeTree> => {
  const directory = await mkdtemp(join(scratch, 'index-'))
  try {
    const index = join(directory, 'index')
    await copyFile(repositoryIndex, index).catch((error: unknown): void => {
      if (!missingFile(error)) throw error
    })
    const excludes = containsPath(root, excludeRoot) ? ['--', '.', `:(exclude)${relative(root, excludeRoot).split('\\').join('/')}`] : []
    const added = await run(['add', '--all', '--ignore-errors', ...excludes], root, { GIT_INDEX_FILE: index }, [0, 1])
    const issues = new Map<string, string>()
    if (added.code !== 0) {
      const candidates = await run(['ls-files', '--cached', '--others', '--exclude-standard', '-z'], root)
      for (const path of new Set(candidates.stdout.split('\0').filter(Boolean))) {
        try {
          if (!(await lstat(resolve(root, path))).isFile()) continue
          const handle = await open(resolve(root, path), 'r')
          await handle.close()
        } catch (error: unknown) {
          if (!missingFile(error)) issues.set(path, error instanceof Error ? error.message.slice(0, 1500) : '文件无法读取')
        }
      }
    }
    const oid = (await run(['write-tree'], root, { GIT_INDEX_FILE: index })).stdout.trim()
    const tree = await run(['ls-tree', '-r', '-l', '-z', oid], root)
    const files = new Map<string, ChangeBlob>()
    const links = new Set<string>()
    tree.stdout
      .split('\0')
      .filter(Boolean)
      .forEach((entry): void => {
        const match = /^(\d+) blob ([a-f0-9]+)\s+(\d+)\t([\s\S]*)$/u.exec(entry)
        if (match) files.set(match[4]!, { mode: match[1]!, oid: match[2]!, bytes: Number(match[3]) })
        if (entry.startsWith('160000 ')) links.add(entry.slice(entry.indexOf('\t') + 1))
      })
    return { oid, files, links, issues, warning: added.code === 0 ? '' : `部分文件无法捕获：${added.stderr.trim().slice(0, 1500)}` }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

const workspaceChanges = async (run: GitRun, root: string, before: ChangeTree, after: ChangeTree): Promise<GitChange[]> => {
  const result = await run(['diff-tree', '-r', '--no-renames', '--no-ext-diff', '--no-textconv', '--numstat', '-z', before.oid, after.oid], root)
  return result.stdout
    .split('\0')
    .filter(Boolean)
    .flatMap((entry): GitChange[] => {
      const first = entry.indexOf('\t'),
        second = entry.indexOf('\t', first + 1)
      const path = entry.slice(second + 1)
      if (!before.files.has(path) && !after.files.has(path)) return [] // Gitlinks never expose nested repository contents.
      const added = entry.slice(0, first),
        deleted = entry.slice(first + 1, second)
      return [{ path, added: added === '-' ? 0 : Number(added), deleted: deleted === '-' ? 0 : Number(deleted), binary: added === '-' || deleted === '-' }]
    })
}

const ignoredWorkspacePaths = async (run: GitRun, root: string, paths: readonly string[]): Promise<Set<string>> => {
  if (!paths.length) return new Set()
  const result = await run(['check-ignore', '-z', '--stdin'], root, {}, [0, 1], `${paths.join('\0')}\0`)
  return new Set(result.stdout.split('\0').filter(Boolean))
}

const workspaceBlobText = async (run: GitRun, root: string, blob: ChangeBlob): Promise<string> => {
  if (blob.bytes > changeFileBytes) throw new Error('文件超过 2 MiB 比较上限')
  return (await run(['cat-file', 'blob', blob.oid], root)).stdout
}

const workspaceDiff = async (run: GitRun, root: string, before: ChangeTree, after: ChangeTree, path: string): Promise<string> =>
  (await run(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '--unified=3', before.oid, after.oid, '--', path], root, { GIT_LITERAL_PATHSPECS: '1' })).stdout

/** All object/index writes are redirected to scratch; no shell, hooks, external diff or content filters run. */
export const openWorkspaceChangesGit = async (cwd: string, scratch: string, signal: AbortSignal, excludeRoot = scratch): Promise<WorkspaceChangesGit | null> => {
  const executable = await executablePath(
    'git',
    [systemPath(), ...(process.platform === 'win32' ? [join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git/cmd')] : ['/opt/homebrew/bin', '/usr/local/bin'])].join(delimiter),
  )
  const env = createGitEnvironment()
  await verifyMacGitExecutable(executable, signal)
  const config = ['-c', `core.hooksPath=${scratch}`, '-c', 'core.fsmonitor=false', '-c', 'core.splitIndex=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '-c', 'protocol.allow=never']
  const run = createGitCommand(executable, cwd, config, env, signal)
  const repository = await locateGitRepository(run, cwd)
  if (!repository) return null
  const { root, repositoryObjects, repositoryIndex } = repository
  await disableGitFilters(run, root, config)
  await initializeGitObjectDirectory(scratch, repositoryObjects, env)
  return {
    root,
    snapshot: () => snapshotWorkspaceChanges(run, root, scratch, excludeRoot, repositoryIndex),
    changes: (before, after) => workspaceChanges(run, root, before, after),
    ignored: (paths) => ignoredWorkspacePaths(run, root, paths),
    text: (blob) => workspaceBlobText(run, root, blob),
    diff: (before, after, path) => workspaceDiff(run, root, before, after, path),
  }
}
