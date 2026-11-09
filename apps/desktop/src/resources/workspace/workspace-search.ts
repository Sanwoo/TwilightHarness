import { opendir } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'
import { createContext, Script, type Context } from 'node:vm'
import type { WorkspaceSearchResult, WorkspaceTarget } from '@workspace/shared'
import { ToolExecutionError } from '../../tools/tool-registry.ts'
import { decodeWorkspaceText, probeWorkspaceFile, readWorkspaceBytes, workspaceLimits } from './workspace-fs.ts'

/** Only code-owned expressions enter this VM; patterns remain data and backtracking is interruptible. */
const runSearchRegex = <T>(script: Script, context: Context, remainingMs: number): T => {
  try {
    return script.runInContext(context, { timeout: Math.max(1, Math.min(1000, remainingMs)) }) as T
  } catch (error: unknown) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT')
      throw new ToolExecutionError('SEARCH_ABORTED', 'Search regex exceeded its execution budget; simplify the pattern')
    throw error
  }
}

/** Positive glob syntax shared by file discovery and grep's single include filter; dotfiles are ordinary names. */
const globExpression = (pattern: string): RegExp => {
  if (!pattern.trim() || pattern.startsWith('!')) throw new ToolExecutionError('SEARCH_INVALID_PATTERN', 'Use one nonempty positive glob')
  let expression = ''
  let braces = 0
  let index = 0
  while (index < pattern.length) {
    const char = pattern[index++]!
    if (char === '*') {
      if (pattern[index] === '*' && (index === 1 || pattern[index - 2] === '/') && (pattern[index + 1] === '/' || index + 1 === pattern.length)) {
        index++
        expression += pattern[index] === '/' ? '(?:[^/]+/)*' : '.*'
        if (pattern[index] === '/') index++
      } else expression += '[^/]*'
    } else if (char === '?') expression += '[^/]'
    else if (char === '[') {
      const end = pattern.indexOf(']', index)
      if (end < 0) throw new ToolExecutionError('SEARCH_INVALID_PATTERN', 'Unclosed glob character class')
      const body = pattern.slice(index, end)
      expression += `[${body.startsWith('!') ? `^${body.slice(1)}` : body}]`
      index = end + 1
    } else if (char === '{') {
      expression += '(?:'
      braces++
    } else if (char === '}') {
      if (!braces--) throw new ToolExecutionError('SEARCH_INVALID_PATTERN', 'Unbalanced glob braces')
      expression += ')'
    } else if (char === ',' && braces) expression += '|'
    else if (char === '\\') {
      const escaped = pattern[index++]
      if (!escaped) throw new ToolExecutionError('SEARCH_INVALID_PATTERN', 'Incomplete glob escape')
      expression += RegExp.escape(escaped)
    } else expression += RegExp.escape(char)
  }
  if (braces) throw new ToolExecutionError('SEARCH_INVALID_PATTERN', 'Unbalanced glob braces')
  try {
    return new RegExp(`^${expression}$`, 'u')
  } catch {
    throw new ToolExecutionError('SEARCH_INVALID_PATTERN', 'Invalid glob pattern')
  }
}

export const searchWorkspace = async (
  name: 'glob' | 'grep',
  input: { pattern: string; include?: string },
  cwd: string,
  root: WorkspaceTarget,
  resolve: (path: string) => WorkspaceTarget,
  check: (target: WorkspaceTarget) => void,
  signal: AbortSignal,
): Promise<WorkspaceSearchResult> => {
  const include = input.include ?? ''
  if (include && (!include.trim() || include.startsWith('!') || include.includes(','))) throw new ToolExecutionError('SEARCH_INVALID_PATTERN', 'include must be one positive glob, not a list')
  const glob = name === 'glob' ? globExpression(input.pattern) : include ? globExpression(include) : null
  if (name === 'grep') {
    try {
      new RegExp(input.pattern, 'u')
    } catch {
      throw new ToolExecutionError('SEARCH_INVALID_PATTERN', 'Invalid UTF-8 line regular expression')
    }
  }
  const context = createContext({ source: glob?.source, pattern: name === 'grep' ? input.pattern : '', paths: [], text: '' })
  new Script('const glob = source === undefined ? null : new RegExp(source, "u"); const regex = new RegExp(pattern, "u");').runInContext(context, { timeout: 1000 })
  const matchPathScript = new Script('paths.map(path => glob.test(path))')
  const matchLinesScript = new Script(
    '(() => { let total = 0; const matches = []; const lines = text.split(/\\r?\\n/u); if (lines.at(-1) === "") lines.pop(); for (let i = 0; i < lines.length; i++) { if (!regex.test(lines[i])) continue; total++; if (matches.length < 250) matches.push({line: i + 1, text: lines[i].slice(0, 2001)}); } return {total, matches}; })()',
  )
  const started = Date.now()
  const result: WorkspaceSearchResult = {
    cwd,
    root: root.path,
    files: [],
    matches: [],
    total: 0,
    limit: name === 'glob' ? 100 : 250,
    truncated: false,
    incomplete: false,
    skipped: 0,
    visited: 0,
    limits: [],
  }
  const files: { path: string; target: WorkspaceTarget; modified: bigint }[] = []
  let bytesRead = 0
  let outputBytes = 0
  const bounded = (reason: string): void => {
    result.incomplete = true
    if (!result.limits.includes(reason)) result.limits.push(reason)
  }
  const withinBudget = (): boolean => {
    signal.throwIfAborted()
    if (Date.now() - started >= workspaceLimits.searchMs) bounded('30 second search budget reached')
    if (result.visited >= workspaceLimits.searchEntries) bounded('10000 entry search budget reached')
    return !result.limits.some((reason) => reason.includes('search budget'))
  }
  const visit = async (target: WorkspaceTarget, matched?: boolean): Promise<void> => {
    if (!withinBudget()) return
    check(target)
    const stat = probeWorkspaceFile(target.path)
    if (!stat) throw new ToolExecutionError('FS_NOT_FOUND', `Search target not found: ${target.path}`)
    if (stat.isDirectory()) {
      const directory = await opendir(target.path)
      const children: (WorkspaceTarget | undefined)[] = []
      for await (const entry of directory) {
        if (!withinBudget()) break
        children.push(['.git', '.hg', '.svn', '.bzr'].includes(entry.name) || entry.isSymbolicLink() ? undefined : resolve(join(target.path, entry.name)))
        if (children.length === 64) await visitChildren(children.splice(0))
      }
      if (children.length && withinBudget()) await visitChildren(children)
      return
    }
    if (!stat.isFile()) {
      result.skipped++
      return
    }
    const path = relative(cwd, target.path).split(sep).join('/') || basename(target.path)
    if (glob && !(matched ?? matchPaths([target])[0])) return
    if (name === 'glob') {
      result.total++
      files.push({ path, target, modified: stat.mtimeNs })
      return
    }
    if (stat.size > BigInt(workspaceLimits.fileBytes) || bytesRead + Number(stat.size) > workspaceLimits.searchBytes) {
      result.skipped++
      bounded('10 MB per file / 20 MB content search limit; narrow path or include')
      return
    }
    let text: string
    try {
      const read = readWorkspaceBytes(target, () => check(target))
      bytesRead += read.bytes.length
      text = decodeWorkspaceText(read.bytes, target.path)
    } catch (error: unknown) {
      if (!(error instanceof ToolExecutionError) || error.code !== 'FS_NOT_TEXT') throw error
      result.skipped++
      return
    }
    // VM timeout bounds regex backtracking without executing any model-provided JavaScript.
    context.text = text
    const found = runSearchRegex<{ total: number; matches: { line: number; text: string }[] }>(matchLinesScript, context, workspaceLimits.searchMs - (Date.now() - started))
    context.text = ''
    result.total += found.total
    for (const match of found.matches) {
      if (result.matches.length >= result.limit) break
      let text = match.text
      while (Buffer.byteLength(text) > 2000) text = text.slice(0, -1)
      if (/[\uD800-\uDBFF]/u.test(text.at(-1) ?? '')) text = text.slice(0, -1)
      const bytes = Buffer.byteLength(path) + Buffer.byteLength(text) + 32
      if (outputBytes + bytes > workspaceLimits.readBytes) {
        result.truncated = true
        break
      }
      outputBytes += bytes
      result.matches.push({ path, target, line: match.line, text, truncated: text.length < match.text.length })
    }
  }
  const matchPaths = (targets: (WorkspaceTarget | undefined)[]): boolean[] => {
    context.paths = targets.map((target) =>
      !target ? '' : (name === 'glob' ? input.pattern : include).includes('/') ? relative(root.path, target.path).split(sep).join('/') || basename(target.path) : basename(target.path),
    )
    return runSearchRegex<boolean[]>(matchPathScript, context, workspaceLimits.searchMs - (Date.now() - started))
  }
  /** Amortize VM timeout setup over a bounded directory batch; every target still rechecks authority. */
  const visitChildren = async (targets: (WorkspaceTarget | undefined)[]): Promise<void> => {
    const matches = glob ? matchPaths(targets) : undefined
    for (const [index, target] of targets.entries()) {
      if (!withinBudget()) break
      result.visited++
      if (target) await visit(target, matches?.[index])
    }
  }
  await visit(root)
  if (name === 'glob') {
    for (const file of files.sort((a, b) => (a.modified === b.modified ? a.path.localeCompare(b.path) : a.modified > b.modified ? -1 : 1))) {
      const bytes = Buffer.byteLength(file.path)
      if (result.files.length >= result.limit || outputBytes + bytes > workspaceLimits.readBytes) break
      outputBytes += bytes
      result.files.push({ path: file.path, target: file.target })
    }
  }
  result.truncated ||= result.total > (name === 'glob' ? result.files.length : result.matches.length)
  if (result.truncated) result.limits.push('Inline output capped; complete results are not stored. Narrow the search.')
  return result
}
