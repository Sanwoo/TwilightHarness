import type { ResourceLayout, ResourceScope } from '@workspace/shared/resources'
import { normalizeResourceLayout, resourceKey, resourceTabLimit } from '@workspace/shared/resources'
import { readConversationTask } from '../sessions/history-pin.ts'
import { resourceTaskIds } from './resource-tasks.ts'
import type { ResourceResources } from './resource-types.ts'

export type { ResourceResources } from './resource-types.ts'
export { clearResourceFacts, resourceToolFacts } from './resource-facts.ts'
export { listPresentedTurns, resourceTaskIds } from './resource-tasks.ts'
export { resourceFileTarget, resourceOpenTarget } from './resource-targets.ts'
export { listResources } from './resource-list.ts'
export { authorizeTurnChanges, readResource } from './resource-read.ts'

/** Validate persisted identities without dropping unavailable tabs, so they can be retried or closed. */
export const checkedResourceLayout = (resources: ResourceResources, input: ResourceScope, layout: ResourceLayout): ResourceLayout => {
  const ids = resourceTaskIds(resources, input)
  for (const tab of layout.tabs) if (tab.kind === 'subagent' && !ids.has(tab.taskId)) readConversationTask(resources, { ...input, taskId: tab.taskId, taskVersion: tab.taskVersion })
  const normalized = normalizeResourceLayout(layout)
  if (new Set(normalized.tabs.map(resourceKey)).size > resourceTabLimit) throw new Error(`Too many resource tabs (maximum ${resourceTabLimit})`)
  return normalized
}
