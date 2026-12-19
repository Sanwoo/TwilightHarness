/**
 * Module: resources/resource-tasks
 * Responsibility: authenticated session/task membership resolution and presented-event grouping.
 * Boundary: resolves actual task ownership on every operation; present declarations grant no file authority.
 */
import type { Static } from 'typebox'
import type { PresentedFilesInput, PresentedEvent, PresentedTurnsInput, ResourceList, ResourceScope } from '@workspace/shared/resources'
import type { TaskState } from '@workspace/shared/tasks'
import { resolveSubagent } from '../execution/agent/subagent-access.ts'
import { readConversationTask } from '../sessions/history-pin.ts'
import { presentedRows } from './presented-files.ts'
import type { PresentedResources } from './resource-types.ts'

/** Resolve the authenticated session and its actual task membership on every operation. */
export const resourceTaskIds = (resources: PresentedResources, input: ResourceScope): Set<string> => {
  if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation || !resources.projectSnapshot(input.projectId)) throw new Error('Resource scope expired')
  const addressed = readConversationTask(resources, input)
  if (addressed.inherited) return new Set([input.taskId])
  const conversation = resources.conversations.find(input.taskId)
  // A claimed turn can retain its reserved ID without ever creating a task.
  return new Set(
    conversation ? [conversation.rootTaskId, ...conversation.turns.flatMap((turn): string[] => (turn.taskId && resources.findTask(turn.taskId) ? [turn.taskId] : [])), input.taskId] : [input.taskId],
  )
}

/** Load the addressed task plus every known task id in one map, reusing preloaded task state. */
export const readResourceTasks = (resources: PresentedResources, input: ResourceScope, ids: Iterable<string>, known: ReadonlyMap<string, TaskState> = new Map()): Map<string, TaskState> =>
  new Map([...ids].map((taskId) => [taskId, known.get(taskId) ?? readConversationTask(resources, { ...input, taskId }).task]))

/** Resolve presented events for a child attempt or the addressed conversation's tasks. */
export const presentedEvents = (resources: PresentedResources, input: Static<typeof PresentedFilesInput>, tasks: ReadonlyMap<string, TaskState>): PresentedEvent[] => {
  if (input.child) {
    if (!input.taskVersion) throw new Error('Child task version required')
    const { actor } = resolveSubagent(resources, { ...input, taskVersion: input.taskVersion, child: input.child })
    return actor.agent?.presented ?? []
  }
  return [...tasks.values()].flatMap((task) => task.agent?.presented ?? []).filter((event) => event.sessionId === input.conversationId)
}

/** Build the presented resource list for one turn from resolved task events. */
export const presentedFiles = (resources: PresentedResources, input: Static<typeof PresentedFilesInput>, tasks: ReadonlyMap<string, TaskState>): ResourceList => {
  return presentedRows(presentedEvents(resources, input, tasks), input.turnId)
}

/** Group presented events into one resource list per requested turn. */
export const listPresentedTurns = (resources: PresentedResources, input: Static<typeof PresentedTurnsInput>): { turnId: string; files: ResourceList }[] => {
  const ids = resourceTaskIds(resources, input)
  const events = presentedEvents(resources, input, input.child ? new Map() : readResourceTasks(resources, input, ids))
  const groups = new Map(input.turnIds.map((id): [string, PresentedEvent[]] => [id, []]))
  for (const event of events) groups.get(event.turnId)?.push(event)
  return [...groups].map(([turnId, declarations]) => ({ turnId, files: presentedRows(declarations) }))
}
