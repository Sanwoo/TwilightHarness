import type { SessionSearchRequest, SessionSearchResult } from '@workspace/shared'
import { scheduler } from 'node:timers/promises'
import type { ProfileResources } from '../app/profile-resources.ts'
import type { createConversationHistory } from './conversation-history.ts'
import { readConversationTask } from './history-pin.ts'
import { assertSessionScope, sessionDirectory, type SessionDirectoryResources } from './session-manager.ts'

type SearchResources = SessionDirectoryResources & Pick<ProfileResources, 'readTask' | 'readTaskVersion'>

/** Query-provider pages are private; callers receive one authorized 20-session result set. */
export const createSessionSearch = (
  provider: ReturnType<typeof createConversationHistory>['search'],
): {
  search: (resources: SearchResources, input: SessionSearchRequest) => Promise<SessionSearchResult>
  dispose: () => void
} => {
  const active = new WeakMap<object, AbortController>()
  const lifetime = new AbortController()
  return {
    search: async (resources, input): Promise<SessionSearchResult> => {
      lifetime.signal.throwIfAborted()
      assertSessionScope(resources, input)
      const scope = resources.scope
      active.get(scope)?.abort()
      const controller = new AbortController()
      const signal = AbortSignal.any([lifetime.signal, controller.signal])
      active.set(scope, controller)
      try {
        const query = input.query.trim()
        if (!query) throw new Error('Empty search')
        const directory = await sessionDirectory(resources)
        signal.throwIfAborted()
        const entries = directory.entries
          .filter((entry) => !input.range || input.range === 'all' || entry.archived === (input.range === 'archived'))
          .toSorted((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
        const results: SessionSearchResult['results'] = []
        let position = 0,
          offset = 0,
          unavailable = 0
        let calls = 0
        const exhausted = new Error('Session search provider exceeded the 100-call work budget')
        while (position < entries.length && results.length <= 20) {
          signal.throwIfAborted()
          assertSessionScope(resources, input)
          const entry = entries[position]!
          if (entry.blank) {
            position++
            offset = 0
            continue
          }
          if (!entry.local) {
            unavailable++
            position++
            offset = 0
            continue
          }
          try {
            const taskId = entry.draft ? entry.source!.taskId : entry.taskId
            const task = entry.draft
              ? readConversationTask(resources, { projectId: entry.projectId, conversationId: entry.id, taskId, taskVersion: entry.source!.version }).task
              : resources.readTask(taskId)
            if (entry.draft && (task.version !== entry.source!.version || task.attempt !== entry.source!.attempt)) throw new Error('Fork search source changed')
            signal.throwIfAborted()
            if (calls >= 100) throw exhausted
            calls++
            const match = provider(resources, { ...resources.scope, projectId: entry.projectId, taskId, taskVersion: task.version, conversationId: entry.id }, query, offset)
            if (match.snippet) results.push({ id: entry.id, projectId: entry.projectId, taskId: entry.taskId, snippet: [...match.snippet].slice(0, 240).join('') })
            if (match.unavailable) unavailable++
            if (!match.snippet && match.next !== null) offset = match.next
            else {
              position++
              offset = 0
            }
          } catch (error) {
            signal.throwIfAborted()
            if (error === exhausted) throw error
            unavailable++
            position++
            offset = 0
          }
          await scheduler.yield()
        }
        signal.throwIfAborted()
        return { ...resources.scope, query, results: results.slice(0, 20), hasMore: results.length > 20, unavailable }
      } finally {
        if (active.get(scope) === controller) active.delete(scope)
      }
    },
    dispose: (): void => lifetime.abort(),
  }
}
