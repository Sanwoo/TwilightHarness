import type { SessionSearchRequest, SessionSearchResult } from '@workspace/shared/sessions'
import { scheduler } from 'node:timers/promises'
import type { TaskApi } from '../kernel/contracts/profile.ts'
import type { createConversationHistory } from './conversation-history.ts'
import { readConversationTask } from './history-pin.ts'
import { assertSessionScope, sessionDirectory, type SessionDirectoryResources } from './session-manager.ts'

type SearchResources = SessionDirectoryResources & Pick<TaskApi, 'readTask' | 'readTaskVersion'>
type SearchProvider = ReturnType<typeof createConversationHistory>['search']
type SearchEntry = Awaited<ReturnType<typeof sessionDirectory>>['entries'][number]
type SearchOutcome = {
  result: SessionSearchResult['results'][number] | null
  unavailable: boolean
  nextOffset: number | null
}

/** Query one session entry while keeping provider calls inside the shared work budget. */
const searchEntry = (
  resources: SearchResources,
  provider: SearchProvider,
  entry: SearchEntry,
  query: string,
  offset: number,
  signal: AbortSignal,
  budget: { calls: number },
  exhausted: Error,
): SearchOutcome => {
  try {
    const taskId = entry.draft ? entry.source!.taskId : entry.taskId
    const task = entry.draft ? readConversationTask(resources, { projectId: entry.projectId, conversationId: entry.id, taskId, taskVersion: entry.source!.version }).task : resources.readTask(taskId)
    if (entry.draft && (task.version !== entry.source!.version || task.attempt !== entry.source!.attempt)) throw new Error('Fork search source changed')
    signal.throwIfAborted()
    if (budget.calls >= 100) throw exhausted
    budget.calls++
    const match = provider(resources, { ...resources.scope, projectId: entry.projectId, taskId, taskVersion: task.version, conversationId: entry.id }, query, offset)
    const result = match.snippet ? { id: entry.id, projectId: entry.projectId, taskId: entry.taskId, snippet: [...match.snippet].slice(0, 240).join('') } : null
    return { result, unavailable: match.unavailable, nextOffset: !match.snippet && match.next !== null ? match.next : null }
  } catch (error) {
    signal.throwIfAborted()
    if (error === exhausted) throw error
    return { result: null, unavailable: true, nextOffset: null }
  }
}

/** Walk authorized sessions in recency order with cancellation and a finite provider call budget. */
const collectSearchResults = async (
  resources: SearchResources,
  input: SessionSearchRequest,
  entries: SearchEntry[],
  provider: SearchProvider,
  query: string,
  signal: AbortSignal,
): Promise<{ results: SessionSearchResult['results']; unavailable: number }> => {
  const results: SessionSearchResult['results'] = []
  const budget = { calls: 0 }
  let position = 0,
    offset = 0,
    unavailable = 0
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
    const outcome = searchEntry(resources, provider, entry, query, offset, signal, budget, exhausted)
    if (outcome.result) results.push(outcome.result)
    if (outcome.unavailable) unavailable++
    if (outcome.nextOffset !== null) offset = outcome.nextOffset
    else {
      position++
      offset = 0
    }
    await scheduler.yield()
  }
  return { results, unavailable }
}

const runSessionSearch = async (resources: SearchResources, input: SessionSearchRequest, provider: SearchProvider, signal: AbortSignal): Promise<SessionSearchResult> => {
  const query = input.query.trim()
  if (!query) throw new Error('Empty search')
  const directory = await sessionDirectory(resources)
  signal.throwIfAborted()
  const entries = directory.entries
    .filter((entry) => !input.range || input.range === 'all' || entry.archived === (input.range === 'archived'))
    .toSorted((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
  const found = await collectSearchResults(resources, input, entries, provider, query, signal)
  signal.throwIfAborted()
  return { ...resources.scope, query, results: found.results.slice(0, 20), hasMore: found.results.length > 20, unavailable: found.unavailable }
}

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
      active.set(scope, controller)
      try {
        return await runSessionSearch(resources, input, provider, AbortSignal.any([lifetime.signal, controller.signal]))
      } finally {
        if (active.get(scope) === controller) active.delete(scope)
      }
    },
    dispose: (): void => lifetime.abort(),
  }
}
