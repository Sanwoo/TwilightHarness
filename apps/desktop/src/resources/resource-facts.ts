/**
 * Module: resources/resource-facts
 * Responsibility: durable issued tool fact cache and per-task fact extraction for resource presentation.
 * Boundary: caches only metadata decoded from committed artifacts; never live grants or resolved paths.
 */
import type { TaskState } from '@workspace/shared/tasks'
import { BrowserObservationSchema } from '@workspace/shared/capabilities'
import { WorkspaceImageResultSchema, WorkspaceMutationResultSchema, WorkspaceReadResultSchema, WorkspaceSearchResultSchema } from '@workspace/shared/resources'
import { LRUCache } from 'lru-cache'
import type { Static } from 'typebox'
import { matchesSchema } from '@workspace/shared/common'
import { PiReplySchema } from '../execution/runtime/runtime-protocol.ts'
import type { ResourceResources } from './resource-types.ts'

/** Parsed tool fact metadata variants issued by committed tool results. */
export type ToolFactMetadata =
  | { kind: 'mutation'; value: Static<typeof WorkspaceMutationResultSchema> }
  | { kind: 'read'; value: Static<typeof WorkspaceReadResultSchema> }
  | { kind: 'image'; value: Static<typeof WorkspaceImageResultSchema> }
  | { kind: 'search'; value: Static<typeof WorkspaceSearchResultSchema> }
  | { kind: 'browser'; value: Pick<Static<typeof BrowserObservationSchema>, 'screenshot' | 'downloads'> }

/** One issued tool fact annotated with its originating tool and actor identity. */
export type ToolFact = ToolFactMetadata & { id: string; actorId?: string }

type ToolFactResources = Pick<ResourceResources, 'scope' | 'readArtifact'>
type ToolResultRef = NonNullable<TaskState['tools'][number]['result']>
type FactCache = { scope: string; entries: LRUCache<string, { fact: ToolFactMetadata | null }> }
const toolFacts = new WeakMap<ToolFactResources, FactCache>()

/** Drop cached issued tool facts for a disposed resource scope. */
export const clearResourceFacts = (resources: ToolFactResources): void => {
  toolFacts.delete(resources)
}

const cacheFor = (resources: ToolFactResources, scope: string): FactCache => {
  const existing = toolFacts.get(resources)
  if (existing && existing.scope === scope) return existing
  const created: FactCache = { scope, entries: new LRUCache({ max: 1024 }) }
  toolFacts.set(resources, created)
  return created
}

const parseToolFact = (resources: ToolFactResources, projectId: string, result: ToolResultRef): ToolFactMetadata | null => {
  const reply: unknown = JSON.parse(resources.readArtifact(projectId, result))
  const value = matchesSchema(PiReplySchema, reply) && !reply.isError ? reply.result?.value : undefined
  if (matchesSchema(BrowserObservationSchema, value)) return { kind: 'browser', value: { ...(value.screenshot === undefined ? {} : { screenshot: value.screenshot }), downloads: value.downloads } }
  if (matchesSchema(WorkspaceReadResultSchema, value)) return { kind: 'read', value: { ...value, lines: [] } }
  if (matchesSchema(WorkspaceSearchResultSchema, value)) return { kind: 'search', value: { ...value, matches: value.matches.map((row) => ({ ...row, text: '' })) } }
  if (matchesSchema(WorkspaceMutationResultSchema, value)) return { kind: 'mutation', value }
  if (matchesSchema(WorkspaceImageResultSchema, value)) return { kind: 'image', value }
  return null
}

/** Cache only issued metadata from committed results, never live grants or resolved filesystem targets. */
export const resourceToolFacts = (resources: ToolFactResources, task: Pick<TaskState, 'projectId' | 'tools'>): ToolFact[] => {
  const scope = `${resources.scope.scopeId}:${resources.scope.generation}`
  const cache = cacheFor(resources, scope)
  const facts: ToolFact[] = []
  for (const tool of task.tools) {
    if (!tool.result || tool.isError) continue
    const key = `${task.projectId}/${tool.result.id}/${tool.result.hash}/${tool.result.bytes}`
    let cached = cache.entries.get(key)
    if (!cached) {
      cached = { fact: parseToolFact(resources, task.projectId, tool.result) }
      cache.entries.set(key, cached)
    }
    if (cached.fact) facts.push({ ...cached.fact, id: tool.id, ...(tool.actorId === undefined ? {} : { actorId: tool.actorId }) })
  }
  return facts
}
