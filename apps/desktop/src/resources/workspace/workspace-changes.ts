import { createHash } from 'node:crypto'
import { lstat, mkdtemp, open, readFile, readlink, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import type { WorkspaceChangesSummary, WorkspaceChangedFile, WorkspaceFileDiff } from '@workspace/shared'
import type { ProfileResources } from '../../app/profile-services.ts'
import type { RequestLifecycleContext } from '../../execution/agent/pi-lifecycle.ts'
import { canonicalWorkspacePath, containsWorkspacePath, missingFile } from './workspace-fs.ts'
import { changeFileBytes, openWorkspaceChangesGit, type ChangeBlob, type ChangeTree, type WorkspaceChangesGit } from './workspace-changes-git.ts'

type Capture = { kind: 'absent' } | { kind: 'file'; file: string; bytes: number; binary: boolean } | { kind: 'oversized'; bytes: number } | { kind: 'unavailable'; reason: string }
type Side = Capture | { kind: 'git'; blob: ChangeBlob; git: WorkspaceChangesGit }
interface Comparison {
  absolute: string
  file: WorkspaceChangedFile
  before: Side
  after: Side
  git?: { repository: WorkspaceChangesGit; before: ChangeTree; after: ChangeTree; path: string }
}
interface Turn {
  input: RequestLifecycleContext
  cwd: string | null
  directory: Promise<string>
  baseline?: { git: WorkspaceChangesGit; tree: ChangeTree }
  reason: string
  captures: Map<string, Promise<Capture>>
}
interface WorkspaceChangeRecord {
  taskId: string
  summary: WorkspaceChangesSummary
  comparisons: Comparison[]
}
export interface WorkspaceChanges {
  summary: (sessionId: string, turnId: string) => WorkspaceChangesSummary | undefined
  diff: (sessionId: string, turnId: string, index: number, signal: AbortSignal) => Promise<WorkspaceFileDiff | undefined>
  disposeSession: (sessionId: string) => Promise<void>
  dispose: () => Promise<void>
}
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 2000)
const bytes = (side: Side): number | null => (side.kind === 'git' ? side.blob.bytes : side.kind === 'file' || side.kind === 'oversized' ? side.bytes : null)
const key = (sessionId: string, turnId: string): string => `${sessionId}:${turnId}`
const expired = '本轮 Diff 仅在原 Host / Session 生命周期内可用；重启或释放后无法读取。工具文件变更回执仍可单独打开。'
export const workspaceChangesExpired = expired

/** Observe awaited extension stages without making capture or presentation faults into Agent failures. */
export const createWorkspaceChanges = (resources: ProfileResources): WorkspaceChanges => {
  const turns = new Map<string, Turn>()
  const records = new Map<string, WorkspaceChangeRecord>()
  const sessions = new Map<string, { directory: Promise<string>; lifetime: AbortController }>()
  const pending = new Set<Promise<void>>()
  const temporaryRoots = [canonicalWorkspacePath(tmpdir(), '.').path, '/tmp', '/private/tmp']
  let disposed = false
  const observe = (work: () => Promise<void>): Promise<void> => {
    const result = work().catch((error: unknown): void => {
      if (!disposed) console.warn('Workspace changes:', message(error))
    })
    pending.add(result)
    void result.finally((): void => {
      pending.delete(result)
    })
    return result
  }
  const guard = (input: Pick<RequestLifecycleContext, 'state' | 'sessionId'>, path: string): void => {
    const task = resources.readTask(input.state.taskId)
    if (disposed || !sessions.has(input.sessionId) || task.agent?.sessionId !== input.sessionId || task.authorization?.fileAccess === false) throw new Error('会话文件许可不可用')
    resources.workspace.authorizePath(task.projectId, task.taskId, input.sessionId, path)
  }
  const storeCapture = async (turn: Turn, content: Buffer): Promise<Capture> => {
    const file = join(await turn.directory, createHash('sha256').update(content).digest('hex'))
    await writeFile(file, content, { flag: 'wx' }).catch((error: unknown): void => {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error
    })
    return { kind: 'file', file, bytes: content.length, binary: content.subarray(0, 8000).includes(0) }
  }
  const capture = async (turn: Turn, path: string): Promise<Capture> => {
    try {
      guard(turn.input, path)
      const stat = await lstat(path)
      if (stat.isSymbolicLink()) {
        return await storeCapture(turn, Buffer.from(await readlink(path)))
      }
      if (!stat.isFile()) return { kind: 'unavailable', reason: '目标不是普通文件' }
      if (stat.size > changeFileBytes) return { kind: 'oversized', bytes: stat.size }
      const handle = await open(path, 'r')
      try {
        const buffer = Buffer.alloc(changeFileBytes + 1)
        let length = 0
        while (length < buffer.length) {
          const read = await handle.read(buffer, length, buffer.length - length, length)
          if (!read.bytesRead) break
          length += read.bytesRead
        }
        if (length > changeFileBytes) return { kind: 'oversized', bytes: Math.max(length, stat.size) }
        guard(turn.input, path)
        return await storeCapture(turn, buffer.subarray(0, length))
      } finally {
        await handle.close()
      }
    } catch (error: unknown) {
      return missingFile(error) ? { kind: 'absent' } : { kind: 'unavailable', reason: message(error) }
    }
  }
  const releases = [
    resources.lifecycle.on('beforeTurn', (input) =>
      observe(async (): Promise<void> => {
        if (disposed || resources.readTask(input.state.taskId).agent?.sessionId !== input.sessionId) return
        const header = resources.sessionHeader(input.sessionId)
        if (header.origin === 'subagent' || (header.delegationDepth ?? 0) > 0) return
        const id = key(input.sessionId, input.turnId)
        if (turns.has(id)) return
        let session = sessions.get(input.sessionId)
        if (!session) {
          session = { directory: mkdtemp(join(tmpdir(), 'TwilightHarness-changes-')), lifetime: new AbortController() }
          sessions.set(input.sessionId, session)
        }
        const turn: Turn = { input, cwd: null, directory: session.directory, captures: new Map(), reason: '尚未捕获工作区基线' }
        turns.set(id, turn)
        try {
          const cwd = resources.workspace.cwd(input.state.projectId, input.state.taskId, input.sessionId)
          if (!cwd) {
            turn.reason = '未选择工作目录；只能记录文件工具实际目标'
            return
          }
          turn.cwd = canonicalWorkspacePath(cwd, '.').path
          guard(input, turn.cwd)
          const sessionDirectory = await session.directory
          const directory = await mkdtemp(join(sessionDirectory, 'git-'))
          const git = await openWorkspaceChangesGit(turn.cwd, directory, session.lifetime.signal, sessionDirectory)
          if (!git) {
            turn.reason = '工作目录不在 Git 仓库内；仅捕获文件工具目标，Shell / Node 等其他修改可能不可见'
            return
          }
          guard(input, git.root)
          turn.baseline = { git, tree: await git.snapshot() }
          turn.reason = turn.baseline.tree.warning
        } catch (error: unknown) {
          turn.reason = `Git 基线不可用；仅捕获文件工具目标，Shell / Node 等其他修改可能不可见：${message(error)}`.slice(0, 2000)
        }
      }),
    ),
    resources.lifecycle.on('beforeExecute', (input) =>
      observe(async (): Promise<void> => {
        const turn = turns.get(key(input.sessionId, input.turnId))
        const target = input.tool.workspace?.mutationTarget()
        if (!turn || !target || turn.captures.has(target.path)) return
        const captured = capture(turn, target.path)
        turn.captures.set(target.path, captured)
        await captured
      }),
    ),
    resources.lifecycle.on('afterExecute', (input) =>
      observe(async (): Promise<void> => {
        const turn = turns.get(key(input.sessionId, input.turnId))
        const target = input.tool.workspace?.mutationTarget()
        // Retain the settled tool content; afterTurn refreshes targets to include later Shell or external changes.
        if (turn && target) await capture(turn, target.path)
      }),
    ),
    resources.lifecycle.on('afterTurn', (input) =>
      observe(async (): Promise<void> => {
        const id = key(input.sessionId, input.turnId),
          turn = turns.get(id)
        if (!turn || disposed) return
        const listed = new Map<string, Comparison>()
        let coverage: WorkspaceChangesSummary['coverage'] = turn.cwd ? 'file-tools' : 'unavailable'
        let tree: ChangeTree | undefined
        let ignored = new Set<string>()
        const display = (path: string): string => {
          if (turn.cwd && (containsWorkspacePath(turn.cwd, path) || (turn.baseline && containsWorkspacePath(turn.baseline.git.root, path)))) return relative(turn.cwd, path).split(sep).join('/')
          return containsWorkspacePath(homedir(), path) ? `~/${relative(homedir(), path).split(sep).join('/')}` : path
        }
        const add = (path: string, before: Side, after: Side, added: number, deleted: number, reason?: string, git?: Comparison['git']): void => {
          listed.set(path, {
            absolute: path,
            before,
            after,
            git,
            file: {
              path: display(path),
              change: before.kind === 'absent' ? 'added' : after.kind === 'absent' ? 'deleted' : 'modified',
              added,
              deleted,
              beforeBytes: bytes(before),
              afterBytes: bytes(after),
              ...(reason ? { reason } : {}),
            },
          })
        }
        if (turn.baseline) {
          try {
            const { git, tree: before } = turn.baseline
            guard(input, git.root)
            const after = await git.snapshot()
            tree = after
            const changes = await git.changes(before, after)
            const changed = new Set(changes.map((change) => resolve(git.root, change.path)))
            const links = [...before.links, ...after.links]
            ignored = await git.ignored(
              [...turn.captures.keys()]
                .filter((path) => !changed.has(path) && containsWorkspacePath(git.root, path) && !links.some((link) => containsWorkspacePath(resolve(git.root, link), path)))
                .map((path) => relative(git.root, path).split(sep).join('/')),
            )
            changes.forEach((change): void => {
              const old = before.files.get(change.path),
                current = after.files.get(change.path)
              const reason = Math.max(old?.bytes ?? 0, current?.bytes ?? 0) > changeFileBytes ? '文件超过 2 MiB 比较上限' : change.binary ? '二进制文件不提供文本 Diff' : undefined
              add(
                resolve(git.root, change.path),
                old ? { kind: 'git', git, blob: old } : { kind: 'absent' },
                current ? { kind: 'git', git, blob: current } : { kind: 'absent' },
                change.added,
                change.deleted,
                reason,
                { repository: git, before, after, path: change.path },
              )
            })
            for (const [path, reason] of new Map([...before.issues, ...after.issues]))
              add(resolve(git.root, path), { kind: 'unavailable', reason }, { kind: 'unavailable', reason }, 0, 0, `内容无法读取，无法确认此文件的完整区间变化：${reason}`)
            turn.reason = [before.warning, after.warning].filter(Boolean).join('；').slice(0, 2000)
            coverage = 'git'
          } catch (error: unknown) {
            turn.reason = `Git 轮后捕获不可用；仅展示文件工具目标，其他区间变化无法确认：${message(error)}`.slice(0, 2000)
          }
        }
        const root = turn.baseline?.git.root ?? turn.cwd
        for (const [path, captured] of turn.captures) {
          if (listed.has(path)) continue
          // Unchanged Git-covered paths are authoritative too; a tool capture may start after a Shell edit.
          if (coverage === 'git' && root && containsWorkspacePath(root, path) && !ignored.has(relative(root, path).split(sep).join('/'))) continue
          if (turn.baseline && root && [...turn.baseline.tree.links, ...(tree?.links ?? [])].some((link) => containsWorkspacePath(resolve(root, link), path))) continue
          if (root && !containsWorkspacePath(root, path) && temporaryRoots.some((temporary) => containsWorkspacePath(temporary, path))) continue
          const before = await captured,
            after = await capture(turn, path)
          if ((before.kind === 'absent' && after.kind === 'absent') || (before.kind === 'file' && after.kind === 'file' && before.file === after.file)) continue
          const reason =
            before.kind === 'unavailable'
              ? before.reason
              : after.kind === 'unavailable'
                ? after.reason
                : before.kind === 'oversized' || after.kind === 'oversized'
                  ? '文件超过 2 MiB 比较上限'
                  : (before.kind === 'file' && before.binary) || (after.kind === 'file' && after.binary)
                    ? '二进制文件不提供文本 Diff'
                    : undefined
          try {
            const comparison = reason
              ? null
              : coarseDiff(before.kind === 'file' ? await readFile(before.file, 'utf8') : '', after.kind === 'file' ? await readFile(after.file, 'utf8') : '', display(path))
            add(path, before, after, comparison?.added ?? 0, comparison?.deleted ?? 0, reason)
          } catch (error: unknown) {
            add(path, { kind: 'unavailable', reason: message(error) }, after, 0, 0, message(error))
          }
        }
        if (disposed || !sessions.has(input.sessionId)) return
        const comparisons = [...listed.values()].sort((a, b) => (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0))
        records.set(id, {
          taskId: input.state.taskId,
          summary: {
            sessionId: input.sessionId,
            turnId: input.turnId,
            cwd: turn.cwd,
            coverage,
            reason: turn.reason,
            files: comparisons.slice(0, 500).map((row) => row.file),
            total: comparisons.length,
            added: comparisons.reduce((sum, row) => sum + row.file.added, 0),
            deleted: comparisons.reduce((sum, row) => sum + row.file.deleted, 0),
          },
          comparisons: comparisons.slice(0, 500),
        })
        await resources.updateTask(input.state.taskId, (task) => ({ ...task, agent: { ...task.agent!, workspaceChanges: { sessionId: input.sessionId, turnId: input.turnId } } }))
        turns.delete(id)
      }),
    ),
  ]
  const disposeSession = async (sessionId: string): Promise<void> => {
    const session = sessions.get(sessionId)
    sessions.delete(sessionId)
    session?.lifetime.abort()
    turns.forEach((turn, id): void => {
      if (turn.input.sessionId === sessionId) turns.delete(id)
    })
    records.forEach((record, id): void => {
      if (record.summary.sessionId === sessionId) records.delete(id)
    })
    await Promise.all([...pending])
    if (session) await rm(await session.directory, { recursive: true, force: true })
  }
  return {
    summary: (sessionId, turnId) => {
      const record = records.get(key(sessionId, turnId))
      if (!record) return undefined
      const input = { sessionId, state: resources.readTask(record.taskId) }
      if (record.summary.cwd) guard(input, record.summary.cwd)
      record.comparisons.forEach((comparison) => guard(input, comparison.absolute))
      return record.summary
    },
    diff: async (sessionId, turnId, index, signal): Promise<WorkspaceFileDiff | undefined> => {
      signal.throwIfAborted()
      const record = records.get(key(sessionId, turnId)),
        comparison = record?.comparisons[index]
      if (!record || !comparison) return undefined
      const input = { sessionId, state: resources.readTask(record.taskId) }
      guard(input, comparison.absolute)
      const { file, before, after, git } = comparison
      const unavailable = (kind: WorkspaceFileDiff['kind'], reason: string): WorkspaceFileDiff => ({ file, kind, diff: '', coarse: false, reason })
      let result: WorkspaceFileDiff
      if ((bytes(before) ?? 0) > changeFileBytes || (bytes(after) ?? 0) > changeFileBytes) result = unavailable('oversized', '文件超过 2 MiB 比较上限')
      else if (file.reason === '二进制文件不提供文本 Diff') result = unavailable('binary', file.reason)
      else if (before.kind === 'unavailable' || after.kind === 'unavailable') result = unavailable('unavailable', file.reason ?? '内容无法读取')
      else {
        try {
          const text = async (side: Side): Promise<string> => (side.kind === 'git' ? side.git.text(side.blob) : side.kind === 'file' ? readFile(side.file, { encoding: 'utf8', signal }) : '')
          const [old, current] = await Promise.all([text(before), text(after)])
          if (old.slice(0, 8000).includes('\0') || current.slice(0, 8000).includes('\0')) result = unavailable('binary', '二进制文件不提供文本 Diff')
          else {
            const diff = git ? await git.repository.diff(git.before, git.after, git.path) : coarseDiff(old, current, file.path).diff
            result =
              Buffer.byteLength(diff) > 8 * 1024 * 1024
                ? unavailable('oversized', 'Diff 输出超过 8 MiB 上限')
                : { file, kind: 'text', diff, coarse: !git, reason: git ? '' : '文件工具内容比较；连续变化区间以单个块显示' }
          }
        } catch (error: unknown) {
          result = unavailable('unavailable', message(error))
        }
      }
      signal.throwIfAborted()
      if (records.get(key(sessionId, turnId)) !== record) return undefined
      guard(input, comparison.absolute)
      return result
    },
    disposeSession,
    dispose: async (): Promise<void> => {
      disposed = true
      releases.forEach((release) => release())
      await Promise.all([...sessions.keys()].map(disposeSession))
    },
  }
}

/** A bounded, dependency-free comparison for Hosts without Git; no request/model state is involved. */
const coarseDiff = (before: string, after: string, path: string): { diff: string; added: number; deleted: number } => {
  const lines = (text: string): string[] => (text ? text.replace(/\n$/u, '').split('\n') : [])
  const old = lines(before),
    current = lines(after)
  let prefix = 0,
    suffix = 0
  while (prefix < old.length && prefix < current.length && old[prefix] === current[prefix]) prefix++
  while (suffix < old.length - prefix && suffix < current.length - prefix && old[old.length - 1 - suffix] === current[current.length - 1 - suffix]) suffix++
  const start = Math.max(0, prefix - 3),
    end = Math.min(suffix, 3)
  const deleted = old.length - prefix - suffix,
    added = current.length - prefix - suffix
  const body = [
    ...old.slice(start, prefix).map((line) => ` ${line}`),
    ...old.slice(prefix, old.length - suffix).map((line) => `-${line}`),
    ...current.slice(prefix, current.length - suffix).map((line) => `+${line}`),
    ...old.slice(old.length - suffix, old.length - suffix + end).map((line) => ` ${line}`),
  ]
  if (before.endsWith('\n') !== after.endsWith('\n')) body.push('\\ No newline at end of file changed')
  return { added, deleted, diff: `--- a/${path}\n+++ b/${path}\n@@ -${start + 1},${prefix - start + deleted + end} +${start + 1},${prefix - start + added + end} @@\n${body.join('\n')}\n` }
}
