/**
 * Module: resources/workspace/workspace-changes-capture
 * Responsibility: observe turn change work, reauthorize paths and capture bounded file/symlink content snapshots.
 * Boundary: stores snapshots under the turn's private directory without granting file authority.
 */
import { createHash } from 'node:crypto'
import { lstat, open, readlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RequestLifecycleContext } from '../../execution/agent/pi-lifecycle.ts'
import { changeFileBytes } from './workspace-changes-git.ts'
import { changeMessage, type Capture, type Turn, type WorkspaceChangesContext } from './workspace-changes-types.ts'
import { missingFile } from './workspace-fs.ts'

/** Run background capture work without turning capture or presentation faults into Agent failures. */
export const observeWorkspaceChange = (context: WorkspaceChangesContext, work: () => Promise<void>): Promise<void> => {
  const result = work().catch((error: unknown): void => {
    if (!context.disposed) console.warn('Workspace changes:', changeMessage(error))
  })
  context.pending.add(result)
  void result.finally((): void => {
    context.pending.delete(result)
  })
  return result
}

/** Recheck Session ownership and file authority before every capture or cleanup boundary. */
export const guardWorkspaceChange = (context: WorkspaceChangesContext, input: Pick<RequestLifecycleContext, 'state' | 'sessionId'>, path: string): void => {
  const task = context.resources.readTask(input.state.taskId)
  if (context.disposed || !context.sessions.has(input.sessionId) || task.agent?.sessionId !== input.sessionId || task.authorization?.fileAccess === false) throw new Error('会话文件许可不可用')
  context.resources.workspace.authorizePath(task.projectId, task.taskId, input.sessionId, path)
}

const storeWorkspaceCapture = async (turn: Turn, content: Buffer): Promise<Capture> => {
  const file = join(await turn.directory, createHash('sha256').update(content).digest('hex'))
  await writeFile(file, content, { flag: 'wx' }).catch((error: unknown): void => {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error
  })
  return { kind: 'file', file, bytes: content.length, binary: content.subarray(0, 8000).includes(0) }
}

/** Capture a bounded regular file, symlink target, absent result or unavailable reason for one path. */
export const captureWorkspacePath = async (context: WorkspaceChangesContext, turn: Turn, path: string): Promise<Capture> => {
  try {
    guardWorkspaceChange(context, turn.input, path)
    const stat = await lstat(path)
    if (stat.isSymbolicLink()) {
      return await storeWorkspaceCapture(turn, Buffer.from(await readlink(path)))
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
      guardWorkspaceChange(context, turn.input, path)
      return await storeWorkspaceCapture(turn, buffer.subarray(0, length))
    } finally {
      await handle.close()
    }
  } catch (error: unknown) {
    return missingFile(error) ? { kind: 'absent' } : { kind: 'unavailable', reason: changeMessage(error) }
  }
}
