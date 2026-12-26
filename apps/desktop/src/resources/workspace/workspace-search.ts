import type { WorkspaceSearchOutput, WorkspaceSearchValue, WorkspaceTarget } from '@workspace/shared/resources'
import { parseDto } from '@workspace/shared/common'
import { createHash } from 'node:crypto'
import { isAbsolute, relative, sep } from 'node:path'
import { Type } from 'typebox'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import { formatCompleteWorkspaceSearch, workspaceSearchNeedsOutput } from './workspace-search-presentation.ts'
import { runWorkspaceSearch } from './workspace-search-process.ts'
import { probeWorkspaceFile } from './workspace-fs.ts'

const vcsDirectories = ['.git', '.svn', '.hg', '.bzr', '.jj', '.sl']
const recordSchema = Type.Object({ type: Type.Optional(Type.String()), data: Type.Optional(Type.Unknown()) }, { additionalProperties: true })
const matchSchema = Type.Object(
  {
    path: Type.Object({ text: Type.String() }, { additionalProperties: true }),
    line_number: Type.Integer({ minimum: 1 }),
    lines: Type.Union([Type.Object({ text: Type.String() }, { additionalProperties: true }), Type.Object({ bytes: Type.String() }, { additionalProperties: true })]),
  },
  { additionalProperties: true },
)

const parseWorkspaceSearchMatches = (stdout: string): { path: string; line: number; text: string }[] =>
  stdout.split('\n').flatMap((line) => {
    if (!line) return []
    try {
      const record = parseDto(recordSchema, JSON.parse(line) as unknown)
      if (record.type !== 'match') return []
      const data = parseDto(matchSchema, record.data)
      return [{ path: data.path.text, line: data.line_number, text: 'text' in data.lines ? data.lines.text.replace(/\r?\n$/u, '') : '(line is not valid UTF-8)' }]
    } catch (error) {
      throw new ToolExecutionError('SEARCH_FAILED', `Malformed ripgrep JSON result: ${String(error)}`)
    }
  })

const validateSearchInclude = (include: string): void => {
  if (!include.trim() || include.startsWith('!')) throw new ToolExecutionError('SEARCH_INVALID_PATTERN', 'include must be one nonempty positive glob')
  let braces = 0
  for (const char of include) {
    if (char === '{') braces++
    else if (char === '}') braces = Math.max(0, braces - 1)
    else if (char === ',' && !braces) throw new ToolExecutionError('SEARCH_INVALID_PATTERN', 'include must be one glob, not a comma-separated list; use {a,b} alternation')
  }
}

const validateSearchInput = (name: 'glob' | 'grep', input: { pattern: string; path?: string; include?: string }): string | undefined => {
  if (name === 'glob' ? !input.pattern.trim() : !input.pattern.length) throw new ToolExecutionError('SEARCH_INVALID_PATTERN', 'pattern must be a nonempty string')
  if (input.path !== undefined && !input.path.trim()) throw new ToolExecutionError('SEARCH_INVALID_PATTERN', 'path must be nonblank when given')
  const include = input.include || undefined
  if (name === 'grep' && include !== undefined) validateSearchInclude(include)
  return include
}

const buildSearchArguments = (name: 'glob' | 'grep', input: { pattern: string; path?: string }, include: string | undefined): string[] => {
  const pruning: string[] = []
  if (name === 'glob' && input.path === undefined) {
    const directories = input.pattern.split('/').slice(0, -1)
    if (directories.length && directories.every((part) => /^[\w .-]+$/u.test(part) && part !== '.' && part !== '..' && !vcsDirectories.includes(part))) {
      const directoryGlob = `--glob={${[...new Set(directories)].join(',')}}/`
      if (directoryGlob.length + 12 <= 8192) pruning.push('--glob=!**', directoryGlob)
    }
  }
  const args =
    name === 'glob'
      ? [
          '--files',
          ...pruning,
          `--glob=${input.pattern}`,
          '--sort=modified',
          '--no-ignore',
          '--hidden',
          ...vcsDirectories.flatMap((directory) => [`--glob=!**/${directory}`, `--glob=!**/${directory}/**`]),
        ]
      : ['--json', `--regexp=${input.pattern}`, ...(include ? [`--glob=${include}`] : [])]
  if (input.path !== undefined) args.push('--', input.path)
  return args
}

const authorizeSearchRoot = (root: WorkspaceTarget, check: (target: WorkspaceTarget) => void): void => {
  check(root)
  const stat = probeWorkspaceFile(root.path)
  if (!stat) throw new ToolExecutionError('FS_NOT_FOUND', `Search target not found: ${root.path}`)
  if (!stat.isFile() && !stat.isDirectory()) throw new ToolExecutionError('FS_NOT_REGULAR_FILE', 'Search target must be a regular file or directory')
}

const posixPath = (value: string): string => value.split(sep).join('/')

const displaySearchPath = (path: string, cwd: string): string => {
  if (!isAbsolute(path)) return posixPath(path)
  const part = relative(cwd, path)
  return part === '..' || part.startsWith(`..${sep}`) ? path : posixPath(part) || '.'
}

const resolveSearchTarget = (
  targets: Map<string, WorkspaceTarget>,
  cwd: string,
  target: (path: string) => WorkspaceTarget,
  check: (target: WorkspaceTarget) => void,
  path: string,
): WorkspaceTarget => {
  const cached = targets.get(path)
  if (cached) return cached
  const file = target(isAbsolute(path) ? path : `${cwd}${sep}${path}`)
  check(file)
  targets.set(path, file)
  return file
}

const collectSearchResult = (
  name: 'glob' | 'grep',
  run: { stdout: string; noMatches: boolean },
  cwd: string,
  root: WorkspaceTarget,
  displayPath: (path: string) => string,
  checked: (path: string) => WorkspaceTarget,
): WorkspaceSearchValue => {
  const result: WorkspaceSearchValue = {
    cwd,
    root: root.path,
    files: [],
    matches: [],
    total: 0,
    limit: name === 'glob' ? 100 : 250,
    truncated: false,
    incomplete: false,
    limits: [],
    contentHash: '',
  }
  if (!run.noMatches) {
    if (name === 'glob')
      result.files = run.stdout
        .split('\n')
        .filter(Boolean)
        .map((path) => ({ path: displayPath(path), target: checked(path) }))
    else result.matches = parseWorkspaceSearchMatches(run.stdout).map((match) => ({ ...match, path: displayPath(match.path), target: checked(match.path), truncated: false }))
  }
  result.total = name === 'glob' ? result.files.length : result.matches.length
  result.contentHash = createHash('sha256')
    .update(JSON.stringify([result.files.map((file) => file.path), result.matches.map((match) => [match.path, match.line, match.text])]))
    .digest('hex')
  return result
}

const spillSearchOutput = async (result: WorkspaceSearchValue, name: 'glob' | 'grep', spill?: (suggestedName: string, content: string) => Promise<WorkspaceSearchOutput>): Promise<void> => {
  if (!spill || !workspaceSearchNeedsOutput(result)) return
  try {
    result.fullOutput = await spill(`${name}-results.txt`, formatCompleteWorkspaceSearch(result))
  } catch (error) {
    if (error instanceof ToolExecutionError && ['FS_ACCESS_DENIED', 'SEARCH_ABORTED'].includes(error.code)) throw error
    // A recovery-file failure cannot erase a completed search or replace its complete program value.
    console.warn('Search recovery output could not be saved:', error)
  }
}

/** Match against the Session cwd and pass an explicit search target unchanged, just as the installed DSH search tools do. */
export const searchWorkspace = async (
  name: 'glob' | 'grep',
  input: { pattern: string; path?: string; include?: string },
  cwd: string,
  root: WorkspaceTarget,
  target: (path: string) => WorkspaceTarget,
  check: (target: WorkspaceTarget) => void,
  signal: AbortSignal,
  spill?: (suggestedName: string, content: string) => Promise<WorkspaceSearchOutput>,
): Promise<WorkspaceSearchValue> => {
  const include = validateSearchInput(name, input)
  const args = buildSearchArguments(name, input, include)
  const authorize = (): void => authorizeSearchRoot(root, check)
  authorize()
  const run = await runWorkspaceSearch(args, cwd, signal, authorize)
  check(root)
  const targets = new Map<string, WorkspaceTarget>()
  const checked = (path: string): WorkspaceTarget => resolveSearchTarget(targets, cwd, target, check, path)
  const result = collectSearchResult(name, run, cwd, root, (path) => displaySearchPath(path, cwd), checked)
  await spillSearchOutput(result, name, spill)
  if (signal.aborted) throw new ToolExecutionError('SEARCH_ABORTED', 'Search aborted by its caller')
  check(root)
  return result
}
