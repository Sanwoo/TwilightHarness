/**
 * Module: resources/workspace/workspace-changes-diff
 * Responsibility: bounded text diffs, turn change summaries and session/host disposal for change records.
 * Boundary: reauthorizes records on every read and releases only state owned by the changes handle.
 */
import type { WorkspaceChangesSummary, WorkspaceFileDiff } from '@workspace/shared/resources'
import { readFile, rm } from 'node:fs/promises'
import { changeFileBytes } from './workspace-changes-git.ts'
import { guardWorkspaceChange } from './workspace-changes-capture.ts'
import { changeMessage, sideBytes, turnKey, type Comparison, type Side, type WorkspaceChangesContext } from './workspace-changes-types.ts'

/** A bounded, dependency-free comparison for Hosts without Git; no request/model state is involved. */
export const coarseWorkspaceDiff = (before: string, after: string, path: string): { diff: string; added: number; deleted: number } => {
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

const unavailableWorkspaceDiff = (file: WorkspaceFileDiff['file'], kind: WorkspaceFileDiff['kind'], reason: string): WorkspaceFileDiff => ({ file, kind, diff: '', coarse: false, reason })

const knownUnavailableDiff = (comparison: Comparison): WorkspaceFileDiff | undefined => {
  const { file, before, after } = comparison
  if ((sideBytes(before) ?? 0) > changeFileBytes || (sideBytes(after) ?? 0) > changeFileBytes) return unavailableWorkspaceDiff(file, 'oversized', '文件超过 2 MiB 比较上限')
  if (file.reason === '二进制文件不提供文本 Diff') return unavailableWorkspaceDiff(file, 'binary', file.reason)
  if (before.kind === 'unavailable' || after.kind === 'unavailable') return unavailableWorkspaceDiff(file, 'unavailable', file.reason ?? '内容无法读取')
  return undefined
}

const sideText = (side: Side, signal: AbortSignal): Promise<string> =>
  side.kind === 'git' ? side.git.text(side.blob) : side.kind === 'file' ? readFile(side.file, { encoding: 'utf8', signal }) : Promise.resolve('')

const computeWorkspaceDiff = async (comparison: Comparison, signal: AbortSignal): Promise<WorkspaceFileDiff> => {
  const { file, before, after, git } = comparison
  const known = knownUnavailableDiff(comparison)
  if (known) return known
  try {
    const [old, current] = await Promise.all([sideText(before, signal), sideText(after, signal)])
    if (old.slice(0, 8000).includes('\0') || current.slice(0, 8000).includes('\0')) return unavailableWorkspaceDiff(file, 'binary', '二进制文件不提供文本 Diff')
    const diff = git ? await git.repository.diff(git.before, git.after, git.path) : coarseWorkspaceDiff(old, current, file.path).diff
    if (Buffer.byteLength(diff) > 8 * 1024 * 1024) return unavailableWorkspaceDiff(file, 'oversized', 'Diff 输出超过 8 MiB 上限')
    return { file, kind: 'text', diff, coarse: !git, reason: git ? '' : '文件工具内容比较；连续变化区间以单个块显示' }
  } catch (error: unknown) {
    return unavailableWorkspaceDiff(file, 'unavailable', changeMessage(error))
  }
}

/** Return a recorded turn summary after reauthorizing its cwd and every compared path. */
export const summaryWorkspaceChanges = (context: WorkspaceChangesContext, sessionId: string, turnId: string): WorkspaceChangesSummary | undefined => {
  const record = context.records.get(turnKey(sessionId, turnId))
  if (!record) return undefined
  const input = { sessionId, state: context.resources.readTask(record.taskId) }
  if (record.summary.cwd) guardWorkspaceChange(context, input, record.summary.cwd)
  record.comparisons.forEach((comparison) => guardWorkspaceChange(context, input, comparison.absolute))
  return record.summary
}

/** Compute one authorized comparison diff while rejecting stale records after async reads. */
export const diffWorkspaceChanges = async (context: WorkspaceChangesContext, sessionId: string, turnId: string, index: number, signal: AbortSignal): Promise<WorkspaceFileDiff | undefined> => {
  signal.throwIfAborted()
  const record = context.records.get(turnKey(sessionId, turnId)),
    comparison = record?.comparisons[index]
  if (!record || !comparison) return undefined
  const input = { sessionId, state: context.resources.readTask(record.taskId) }
  guardWorkspaceChange(context, input, comparison.absolute)
  const result = await computeWorkspaceDiff(comparison, signal)
  signal.throwIfAborted()
  if (context.records.get(turnKey(sessionId, turnId)) !== record) return undefined
  guardWorkspaceChange(context, input, comparison.absolute)
  return result
}

/** Remove one session's turns, records, pending captures and private capture directory. */
export const disposeWorkspaceSession = async (context: WorkspaceChangesContext, sessionId: string): Promise<void> => {
  const session = context.sessions.get(sessionId)
  context.sessions.delete(sessionId)
  session?.lifetime.abort()
  context.turns.forEach((turn, id): void => {
    if (turn.input.sessionId === sessionId) context.turns.delete(id)
  })
  context.records.forEach((record, id): void => {
    if (record.summary.sessionId === sessionId) context.records.delete(id)
  })
  await Promise.all([...context.pending])
  if (session) await rm(await session.directory, { recursive: true, force: true })
}

/** Dispose all change observers, await pending captures and clean every session capture directory. */
export const disposeWorkspaceChanges = async (context: WorkspaceChangesContext, releases: readonly (() => void)[]): Promise<void> => {
  context.disposed = true
  releases.forEach((release) => release())
  await Promise.all([...context.sessions.keys()].map((sessionId) => disposeWorkspaceSession(context, sessionId)))
}
