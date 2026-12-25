/**
 * Module: resources/workspace/workspace-changes-turn
 * Responsibility: turn lifecycle observation for workspace baselines, mutation captures and change summaries.
 * Boundary: records comparisons only within live Host/Session lifetimes and never grants new file authority.
 */
import type { WorkspaceChangesSummary } from '@workspace/shared/resources'
import { mkdtemp, readFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import type { RequestLifecycleContext, ToolLifecycleContext } from '../../execution/agent/pi-lifecycle.ts'
import { containsPath } from '../../storage/path-containment.ts'
import { captureWorkspacePath, guardWorkspaceChange, observeWorkspaceChange } from './workspace-changes-capture.ts'
import { coarseWorkspaceDiff } from './workspace-changes-diff.ts'
import { changeFileBytes, openWorkspaceChangesGit, type ChangeTree, type GitChange, type WorkspaceChangesGit } from './workspace-changes-git.ts'
import { changeMessage, sideBytes, turnKey, type Capture, type Comparison, type Side, type Turn, type WorkspaceChangesContext } from './workspace-changes-types.ts'
import { canonicalWorkspacePath } from './workspace-fs.ts'

interface TurnCollection {
  input: RequestLifecycleContext
  turn: Turn
  listed: Map<string, Comparison>
  coverage: WorkspaceChangesSummary['coverage']
  tree: ChangeTree | undefined
  links: string[]
  ignored: Set<string>
}

const initializeTurnBaseline = async (context: WorkspaceChangesContext, turn: Turn, lifetimeSignal: AbortSignal, input: RequestLifecycleContext): Promise<void> => {
  try {
    const cwd = context.resources.workspace.cwd(input.state.projectId, input.state.taskId, input.sessionId)
    if (!cwd) {
      turn.reason = '未选择工作目录；只能记录文件工具实际目标'
      return
    }
    turn.cwd = canonicalWorkspacePath(cwd, '.').path
    guardWorkspaceChange(context, input, turn.cwd)
    const sessionDirectory = await turn.directory
    const directory = await mkdtemp(join(sessionDirectory, 'git-'))
    const git = await openWorkspaceChangesGit(turn.cwd, directory, lifetimeSignal, sessionDirectory)
    if (!git) {
      turn.reason = '工作目录不在 Git 仓库内；仅捕获文件工具目标，Shell / Node 等其他修改可能不可见'
      return
    }
    guardWorkspaceChange(context, input, git.root)
    turn.baseline = { git, tree: await git.snapshot() }
    turn.reason = turn.baseline.tree.warning
  } catch (error: unknown) {
    turn.reason = `Git 基线不可用；仅捕获文件工具目标，Shell / Node 等其他修改可能不可见：${changeMessage(error)}`.slice(0, 2000)
  }
}

const handleBeforeTurn = async (context: WorkspaceChangesContext, input: RequestLifecycleContext): Promise<void> => {
  if (context.disposed || context.resources.readTask(input.state.taskId).agent?.sessionId !== input.sessionId) return
  const header = context.resources.sessionHeader(input.sessionId)
  if (header.origin === 'subagent' || (header.delegationDepth ?? 0) > 0) return
  const id = turnKey(input.sessionId, input.turnId)
  if (context.turns.has(id)) return
  let session = context.sessions.get(input.sessionId)
  if (!session) {
    session = { directory: mkdtemp(join(tmpdir(), 'TwilightHarness-changes-')), lifetime: new AbortController() }
    context.sessions.set(input.sessionId, session)
  }
  const turn: Turn = { input, cwd: null, directory: session.directory, captures: new Map(), reason: '尚未捕获工作区基线' }
  context.turns.set(id, turn)
  await initializeTurnBaseline(context, turn, session.lifetime.signal, input)
}

const handleBeforeExecute = async (context: WorkspaceChangesContext, input: ToolLifecycleContext): Promise<void> => {
  const turn = context.turns.get(turnKey(input.sessionId, input.turnId))
  const target = input.tool.workspace?.mutationTarget()
  if (!turn || !target || turn.captures.has(target.path)) return
  const captured = captureWorkspacePath(context, turn, target.path)
  turn.captures.set(target.path, captured)
  await captured
}

const handleAfterExecute = async (context: WorkspaceChangesContext, input: ToolLifecycleContext): Promise<void> => {
  const turn = context.turns.get(turnKey(input.sessionId, input.turnId))
  const target = input.tool.workspace?.mutationTarget()
  // Retain the settled tool content; afterTurn refreshes targets to include later Shell or external changes.
  if (turn && target) await captureWorkspacePath(context, turn, target.path)
}

const displayWorkspaceChangePath = (turn: Turn, path: string): string => {
  if (turn.cwd && (containsPath(turn.cwd, path) || (turn.baseline && containsPath(turn.baseline.git.root, path)))) return relative(turn.cwd, path).split(sep).join('/')
  return containsPath(homedir(), path) ? `~/${relative(homedir(), path).split(sep).join('/')}` : path
}

const addWorkspaceComparison = (
  listed: Map<string, Comparison>,
  turn: Turn,
  path: string,
  before: Side,
  after: Side,
  added: number,
  deleted: number,
  reason?: string,
  git?: Comparison['git'],
): void => {
  listed.set(path, {
    absolute: path,
    before,
    after,
    ...(git === undefined ? {} : { git }),
    file: {
      path: displayWorkspaceChangePath(turn, path),
      change: before.kind === 'absent' ? 'added' : after.kind === 'absent' ? 'deleted' : 'modified',
      added,
      deleted,
      beforeBytes: sideBytes(before),
      afterBytes: sideBytes(after),
      ...(reason ? { reason } : {}),
    },
  })
}

const addGitChange = (listed: Map<string, Comparison>, turn: Turn, git: WorkspaceChangesGit, before: ChangeTree, after: ChangeTree, change: GitChange): void => {
  const old = before.files.get(change.path),
    current = after.files.get(change.path)
  const reason = Math.max(old?.bytes ?? 0, current?.bytes ?? 0) > changeFileBytes ? '文件超过 2 MiB 比较上限' : change.binary ? '二进制文件不提供文本 Diff' : undefined
  addWorkspaceComparison(
    listed,
    turn,
    resolve(git.root, change.path),
    old ? { kind: 'git', git, blob: old } : { kind: 'absent' },
    current ? { kind: 'git', git, blob: current } : { kind: 'absent' },
    change.added,
    change.deleted,
    reason,
    { repository: git, before, after, path: change.path },
  )
}

const collectGitChanges = async (context: WorkspaceChangesContext, collection: TurnCollection): Promise<void> => {
  const { turn, input, listed } = collection
  if (!turn.baseline) return
  try {
    const { git, tree: before } = turn.baseline
    guardWorkspaceChange(context, input, git.root)
    const after = await git.snapshot()
    collection.tree = after
    collection.links = [...before.links, ...after.links]
    const changes = await git.changes(before, after)
    const changed = new Set(changes.map((change) => resolve(git.root, change.path)))
    collection.ignored = await git.ignored(
      [...turn.captures.keys()]
        .filter((path) => !changed.has(path) && containsPath(git.root, path) && !collection.links.some((link) => containsPath(resolve(git.root, link), path)))
        .map((path) => relative(git.root, path).split(sep).join('/')),
    )
    changes.forEach((change): void => {
      addGitChange(listed, turn, git, before, after, change)
    })
    for (const [path, reason] of new Map([...before.issues, ...after.issues]))
      addWorkspaceComparison(listed, turn, resolve(git.root, path), { kind: 'unavailable', reason }, { kind: 'unavailable', reason }, 0, 0, `内容无法读取，无法确认此文件的完整区间变化：${reason}`)
    turn.reason = [before.warning, after.warning].filter(Boolean).join('；').slice(0, 2000)
    collection.coverage = 'git'
  } catch (error: unknown) {
    turn.reason = `Git 轮后捕获不可用；仅展示文件工具目标，其他区间变化无法确认：${changeMessage(error)}`.slice(0, 2000)
  }
}

const capturedChangeRoot = (turn: Turn): string | null => turn.baseline?.git.root ?? turn.cwd

const shouldSkipCapturedChange = (context: WorkspaceChangesContext, collection: TurnCollection, path: string, root: string | null): boolean => {
  if (collection.listed.has(path)) return true
  if (collection.coverage === 'git' && root && containsPath(root, path) && !collection.ignored.has(relative(root, path).split(sep).join('/'))) return true
  if (collection.turn.baseline && root && collection.links.some((link) => containsPath(resolve(root, link), path))) return true
  if (root && !containsPath(root, path) && context.temporaryRoots.some((temporary) => containsPath(temporary, path))) return true
  return false
}

const capturedChangeReason = (before: Capture, after: Capture): string | undefined => {
  if (before.kind === 'unavailable') return before.reason
  if (after.kind === 'unavailable') return after.reason
  if (before.kind === 'oversized' || after.kind === 'oversized') return '文件超过 2 MiB 比较上限'
  if ((before.kind === 'file' && before.binary) || (after.kind === 'file' && after.binary)) return '二进制文件不提供文本 Diff'
  return undefined
}

const addCapturedComparison = async (collection: TurnCollection, path: string, before: Capture, after: Capture): Promise<void> => {
  const reason = capturedChangeReason(before, after)
  try {
    const comparison = reason
      ? null
      : coarseWorkspaceDiff(
          before.kind === 'file' ? await readFile(before.file, 'utf8') : '',
          after.kind === 'file' ? await readFile(after.file, 'utf8') : '',
          displayWorkspaceChangePath(collection.turn, path),
        )
    addWorkspaceComparison(collection.listed, collection.turn, path, before, after, comparison?.added ?? 0, comparison?.deleted ?? 0, reason)
  } catch (error: unknown) {
    addWorkspaceComparison(collection.listed, collection.turn, path, { kind: 'unavailable', reason: changeMessage(error) }, after, 0, 0, changeMessage(error))
  }
}

const capturesEqual = (before: Capture, after: Capture): boolean =>
  (before.kind === 'absent' && after.kind === 'absent') || (before.kind === 'file' && after.kind === 'file' && before.file === after.file)

const collectCapturedChanges = async (context: WorkspaceChangesContext, collection: TurnCollection): Promise<void> => {
  const root = capturedChangeRoot(collection.turn)
  for (const [path, captured] of collection.turn.captures) {
    if (shouldSkipCapturedChange(context, collection, path, root)) continue
    // Unchanged Git-covered paths are authoritative too; a tool capture may start after a Shell edit.
    const before = await captured,
      after = await captureWorkspacePath(context, collection.turn, path)
    if (capturesEqual(before, after)) continue
    await addCapturedComparison(collection, path, before, after)
  }
}

const finalizeTurnRecord = async (context: WorkspaceChangesContext, collection: TurnCollection): Promise<void> => {
  const { input, turn, listed } = collection
  if (context.disposed || !context.sessions.has(input.sessionId)) return
  const comparisons = [...listed.values()].sort((a, b) => (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0))
  context.records.set(turnKey(input.sessionId, input.turnId), {
    taskId: input.state.taskId,
    summary: {
      sessionId: input.sessionId,
      turnId: input.turnId,
      cwd: turn.cwd,
      coverage: collection.coverage,
      reason: turn.reason,
      files: comparisons.slice(0, 500).map((row) => row.file),
      total: comparisons.length,
      added: comparisons.reduce((sum, row) => sum + row.file.added, 0),
      deleted: comparisons.reduce((sum, row) => sum + row.file.deleted, 0),
    },
    comparisons: comparisons.slice(0, 500),
  })
  await context.resources.updateTask(input.state.taskId, (task) => ({ ...task, agent: { ...task.agent!, workspaceChanges: { sessionId: input.sessionId, turnId: input.turnId } } }))
  context.turns.delete(turnKey(input.sessionId, input.turnId))
}

const handleAfterTurn = async (context: WorkspaceChangesContext, input: RequestLifecycleContext): Promise<void> => {
  const id = turnKey(input.sessionId, input.turnId),
    turn = context.turns.get(id)
  if (!turn || context.disposed) return
  const collection: TurnCollection = {
    input,
    turn,
    listed: new Map(),
    coverage: turn.cwd ? 'file-tools' : 'unavailable',
    tree: undefined,
    links: [...(turn.baseline?.tree.links ?? [])],
    ignored: new Set(),
  }
  await collectGitChanges(context, collection)
  await collectCapturedChanges(context, collection)
  await finalizeTurnRecord(context, collection)
}

/** Register lifecycle observers for turn baselines, tool captures and final turn comparison summaries. */
export const createWorkspaceChangeReleases = (context: WorkspaceChangesContext): Array<() => void> => {
  return [
    context.resources.lifecycle.on('beforeTurn', (input) => observeWorkspaceChange(context, () => handleBeforeTurn(context, input))),
    context.resources.lifecycle.on('beforeExecute', (input) => observeWorkspaceChange(context, () => handleBeforeExecute(context, input))),
    context.resources.lifecycle.on('afterExecute', (input) => observeWorkspaceChange(context, () => handleAfterExecute(context, input))),
    context.resources.lifecycle.on('afterTurn', (input) => observeWorkspaceChange(context, () => handleAfterTurn(context, input))),
  ]
}
