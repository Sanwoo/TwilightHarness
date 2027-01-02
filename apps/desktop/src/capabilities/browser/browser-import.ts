import type { LocalProject } from '@workspace/shared/shell'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { ConversationResources, TaskApi, WorkspaceResources } from '../../kernel/contracts/profile.ts'

type BrowserImportServices = Pick<TaskApi, 'readTask'> &
  Pick<WorkspaceResources, 'workspace'> &
  Pick<ConversationResources, 'conversations'> & {
    verify: () => void
    readProject: (id: string) => Pick<LocalProject, 'permissions'>
  }

/** Publish a complete verified download only into this actor's authorized Session directory. */
export const createBrowserImporter =
  (services: BrowserImportServices): WorkspaceResources['acceptBrowserImport'] =>
  async (task, input, childId, signal) => {
    services.verify()
    signal.throwIfAborted()
    const live = services.readTask(task.taskId)
    const child = childId ? live.children.find((child) => child.id === childId) : undefined
    const authorization = child?.work?.subagent?.authorization ?? live.authorization ?? task.authorization
    const row = services.readProject(task.projectId)
    const source = new URL(input.source)
    const sourceProtocol = source.protocol === 'blob:' ? new URL(source.origin).protocol : source.protocol
    if (
      !['http:', 'https:'].includes(sourceProtocol) ||
      source.username ||
      source.password ||
      basename(input.name) !== input.name ||
      !input.name ||
      input.name === '.' ||
      input.name === '..' ||
      input.bytes.length > 32 * 1024 * 1024 ||
      createHash('sha256').update(input.bytes).digest('hex') !== input.hash ||
      live.version !== task.version ||
      live.attempt !== task.attempt ||
      live.generation !== task.generation ||
      live.owner_device_id !== task.owner_device_id ||
      live.phase === 'cancelled' ||
      (childId && (!child?.work || child.attempt !== task.children.find((child) => child.id === childId)?.attempt || child.phase === 'cancelled')) ||
      !row.permissions.fileAccess ||
      authorization?.fileAccess === false
    )
      throw new Error('Browser download authorization changed')
    const sessionId = child?.work?.agent.sessionId ?? services.conversations.find(task.taskId)?.id ?? live.agent!.sessionId
    const cwd = services.workspace.cwd(task.projectId, task.taskId, sessionId)
    if (!cwd) throw new Error('Choose an authorized Session directory before downloading')
    services.workspace.authorizePath(task.projectId, task.taskId, sessionId, cwd)
    const directory = mkdtempSync(join(cwd, 'browser-download-'))
    const path = join(directory, input.name)
    try {
      services.workspace.authorizePath(task.projectId, task.taskId, sessionId, path)
      signal.throwIfAborted()
      writeFileSync(path, input.bytes, { flag: 'wx', mode: 0o600, flush: true })
      signal.throwIfAborted()
      return { id: services.workspace.file(task.projectId, task.taskId, sessionId, path).id, name: input.name, path, source: source.href, hash: input.hash, bytes: input.bytes.length }
    } catch (error: unknown) {
      rmSync(directory, { recursive: true, force: true })
      throw error
    }
  }
