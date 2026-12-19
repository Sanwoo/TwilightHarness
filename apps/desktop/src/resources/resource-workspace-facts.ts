/**
 * Module: resources/resource-workspace-facts
 * Responsibility: reconstruct issued workspace targets and mutation receipts from a session's durable tool facts.
 * Boundary: only reads committed facts and reauthorizes browser downloads through the workspace port.
 */
import type { ResourceScope, WorkspaceMutationResult, WorkspaceTarget } from '@workspace/shared/resources'
import type { TaskState } from '@workspace/shared/tasks'
import { ToolExecutionError } from '../execution/tools/tool-registry.ts'
import { resourceToolFacts, type ToolFact } from './resource-facts.ts'
import { readResourceTasks, resourceTaskIds } from './resource-tasks.ts'
import type { ResourceResources } from './resource-types.ts'

/** Issued workspace target with a flag distinguishing image resources from text files. */
export interface WorkspaceFactTarget {
  target: WorkspaceTarget
  image: boolean
}

/** Issued mutation receipt bound to the task version that committed it. */
export interface WorkspaceFactChange {
  taskId: string
  taskVersion: number
  id: string
  value: WorkspaceMutationResult
}

/** Collected target and mutation receipt maps reconstructed for one resource scope. */
export interface WorkspaceFactsResult {
  targets: Map<string, WorkspaceFactTarget>
  changes: WorkspaceFactChange[]
}

const collectBrowserDownloads = (resources: ResourceResources, input: ResourceScope, taskId: string, downloads: readonly { path: string }[], targets: Map<string, WorkspaceFactTarget>): void => {
  if (!resources.workspace) return
  for (const download of downloads) {
    try {
      const target = resources.workspace.file(input.projectId, taskId, input.conversationId, download.path)
      targets.set(target.id, { target, image: false })
    } catch (error: unknown) {
      if (!(error instanceof ToolExecutionError) || !['FS_NOT_FOUND', 'FS_ACCESS_DENIED', 'FS_NOT_REGULAR_FILE'].includes(error.code)) throw error
    }
  }
}

const collectWorkspaceToolFact = (
  resources: ResourceResources,
  input: ResourceScope,
  taskId: string,
  taskVersion: number,
  tool: ToolFact,
  targets: Map<string, WorkspaceFactTarget>,
  changes: WorkspaceFactChange[],
): void => {
  switch (tool.kind) {
    case 'browser':
      collectBrowserDownloads(resources, input, taskId, tool.value.downloads, targets)
      break
    case 'mutation':
      targets.set(tool.value.target.id, { target: tool.value.target, image: false })
      changes.push({ taskId, taskVersion, id: tool.id, value: tool.value })
      break
    case 'image':
    case 'read':
      targets.set(tool.value.target.id, { target: tool.value.target, image: tool.kind === 'image' })
      break
    case 'search':
      if (tool.value.fullOutput) targets.set(tool.value.fullOutput.target.id, { target: tool.value.fullOutput.target, image: false })
      for (const file of [...tool.value.files, ...tool.value.matches]) if (!targets.has(file.target.id)) targets.set(file.target.id, { target: file.target, image: false })
      break
  }
}

/** Reconstruct only issued identities from this Session's durable tool facts, never from Renderer paths. */
export const workspaceFacts = (
  resources: ResourceResources,
  input: ResourceScope,
  tasks: Map<string, TaskState> = readResourceTasks(
    resources,
    input,
    [...resourceTaskIds(resources, input)].filter((id) => !!resources.findTask(id)),
  ),
): WorkspaceFactsResult => {
  const targets = new Map<string, WorkspaceFactTarget>()
  const changes: WorkspaceFactChange[] = []
  for (const [taskId, task] of tasks) {
    for (const tool of resourceToolFacts(resources, task)) collectWorkspaceToolFact(resources, input, taskId, task.version, tool, targets, changes)
  }
  return { targets, changes }
}
