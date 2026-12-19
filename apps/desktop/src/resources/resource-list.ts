/**
 * Module: resources/resource-list
 * Responsibility: finite resource identity listing from tasks, projects, issued facts, presented files and plugins.
 * Boundary: listing only projects persisted identities and never reads raw input or sends it to a model/cloud.
 */
import type { ResourceList, ResourceScope } from '@workspace/shared/resources'
import type { TaskState } from '@workspace/shared/tasks'
import { basename } from 'node:path'
import { presentedFiles, readResourceTasks, resourceTaskIds } from './resource-tasks.ts'
import type { ResourceResources } from './resource-types.ts'
import { workspaceFacts, type WorkspaceFactsResult, type WorkspaceFactChange } from './resource-workspace-facts.ts'

const childRoleTitles = { agent: '子会话', browser: '浏览器' }

const appendTaskChangeRow = (rows: ResourceList, input: ResourceScope, task: TaskState): void => {
  const changes = task.agent?.workspaceChanges
  if (changes?.sessionId === input.conversationId && changes.turnId === task.agent?.execution?.turnId)
    rows.push({ resource: { kind: 'turn-changes', sessionId: changes.sessionId, id: changes.turnId }, title: `工作区变化 · ${changes.turnId.slice(0, 8)}` })
}

const appendChildRows = (rows: ResourceList, taskId: string, task: TaskState): void => {
  for (const child of task.children) {
    if (!child.work) continue
    if (child.work.browser) rows.push({ resource: { kind: 'browser', id: child.id }, title: `浏览器 · ${child.id.slice(0, 8)}` })
    for (const attempt of [...child.work.attempts.map((row): number => row.attempt), child.attempt])
      rows.push({
        resource: { kind: 'subagent', taskId, taskVersion: task.version, id: child.id, attempt },
        title: `${childRoleTitles[child.work.role]} · ${child.id.slice(0, 8)} · 尝试 ${attempt}`,
      })
  }
}

const appendProjectRows = (rows: ResourceList, resources: ResourceResources, input: ResourceScope): void => {
  const project = resources.projectSnapshot(input.projectId)!
  if (project.permissions.fileAccess)
    for (const file of project.files.filter((file): boolean => file.readable)) rows.push({ resource: { kind: 'file', id: file.id, version: file.version }, title: file.name })
}

const appendFactRows = (rows: ResourceList, facts: WorkspaceFactsResult): void => {
  for (const { target } of facts.targets.values()) rows.push({ resource: { kind: 'workspace-file', id: target.id }, title: `${basename(target.path)} · 当前文件`.slice(0, 160) })
  for (const [index, change] of facts.changes.entries()) appendChangeFactRow(rows, change, index)
}

const appendChangeFactRow = (rows: ResourceList, change: WorkspaceFactChange, index: number): void => {
  rows.push({
    resource: { kind: 'file-change', taskId: change.taskId, taskVersion: change.taskVersion, id: change.id },
    title: `${basename(change.value.target.path)} · 变更回执 ${index + 1}`.slice(0, 160),
  })
}

const appendPluginRows = (rows: ResourceList, resources: ResourceResources): void => {
  for (const module of resources.pluginHost.catalog()) for (const id of module.resources) rows.push({ resource: { kind: 'plugin', pluginId: module.id, id }, title: id === 'skills' ? '内置技能' : id })
}

/** List finite resource identities; listing never reads raw input or sends it to a model/cloud. */
export const listResources = (resources: ResourceResources, input: ResourceScope): ResourceList => {
  const ids = resourceTaskIds(resources, input)
  const tasks = readResourceTasks(
    resources,
    input,
    [...ids].filter((id) => !!resources.findTask(id)),
  )
  const rows: ResourceList = [
    { resource: { kind: 'native', id: 'applications' }, title: '原生应用' },
    { resource: { kind: 'forge', id: 'pr' }, title: 'GitHub PR' },
    { resource: { kind: 'browser', id: input.conversationId }, title: '浏览器' },
  ]
  for (const [taskId, task] of tasks) {
    if (!resources.findTask(taskId)) continue
    appendTaskChangeRow(rows, input, task)
    appendChildRows(rows, taskId, task)
  }
  appendProjectRows(rows, resources, input)
  const facts = workspaceFacts(resources, input, tasks)
  rows.push(...presentedFiles(resources, input, readResourceTasks(resources, input, ids, tasks)))
  appendFactRows(rows, facts)
  appendPluginRows(rows, resources)
  return rows.slice(0, 1000)
}
