/**
 * Forge observation polling, leases and watch refresh timers.
 * Concurrent consumers share bounded host batches; expiry always clears consumer leases and timers.
 */
import type { ForgeScope, ForgeView } from '@workspace/shared/capabilities'
import { forgeReferenceKey } from '@workspace/shared/capabilities'
import { ForgeError, forgeFailure } from './forge-cli.ts'
import { applyObservation, buildForgeView, ensureObservation, resolveForgeContext, type ForgeRuntime, type Observation } from './forge-service-context.ts'

/** Polling and watch subscription surface used by the Forge service facade. */
export interface ForgePoller {
  poll: () => Promise<void>
  refresh: (scope: ForgeScope) => Promise<ForgeView>
  watch: (input: ForgeScope & { watchId: string; active: boolean }) => Promise<ForgeView>
  stop: () => void
  pending: () => Promise<void> | undefined
}

interface PollerState {
  consumers: Map<string, { scope: ForgeScope; expires: number }>
  timer?: NodeJS.Timeout | undefined
  polling?: Promise<void> | undefined
}

interface DueObservation {
  scope: ForgeScope
  value: Observation
  ctx: ReturnType<typeof resolveForgeContext>
}

const activeScopes = (state: PollerState): ForgeScope[] => {
  const now = Date.now()
  state.consumers.forEach((consumer, id) => {
    if (consumer.expires <= now) state.consumers.delete(id)
  })
  return [...new Map([...state.consumers.values()].map(({ scope }) => [scope.conversationId, scope])).values()]
}

const collectDueObservations = (runtime: ForgeRuntime, scopes: ForgeScope[], now: number): DueObservation[] =>
  scopes.flatMap((scope) => {
    try {
      const ctx = resolveForgeContext(runtime.resources, runtime.abort, scope)
      const value = ensureObservation(runtime, scope, ctx)
      return value.due <= now ? [{ scope, value, ctx }] : []
    } catch {
      return []
    }
  })

const refreshDueObservation = async (runtime: ForgeRuntime, due: DueObservation): Promise<void> => {
  const { value, ctx } = due
  try {
    const repository = await runtime.provider.inspect(ctx.cwd, runtime.abort.signal)
    value.repository = repository.repository
    value.branch = repository.branch
    if (!ctx.binding?.ref) {
      value.candidates = await runtime.provider.discover(repository.repository, repository.branch, ctx.cwd, runtime.abort.signal)
      value.error = value.candidates.length ? null : { code: 'no-pr', message: '当前分支没有可发现的 PR；可输入 PR URL 或编号绑定。' }
    }
  } catch (error: unknown) {
    value.error = forgeFailure(error)
    value.candidates = []
  }
  if (!ctx.binding?.ref) {
    const now = Date.now()
    value.refreshing = false
    value.updatedAt = now
    value.due = now + (value.error?.code === 'rate-limited' ? 300000 : 30000)
  }
}

const fetchBoundObservations = async (runtime: ForgeRuntime, due: DueObservation[]): Promise<void> => {
  const bound = due.filter(({ ctx }) => !!ctx.binding?.ref)
  // A bounded batch per host also caps GraphQL complexity and the literal argument size.
  const unique = [...new Map(bound.map(({ ctx }) => [forgeReferenceKey(ctx.binding!.ref!), ctx.binding!.ref!])).values()]
  for (let offset = 0; offset < unique.length; offset += 20) {
    const results = await runtime.provider.fetch(unique.slice(offset, offset + 20), bound[0]!.ctx.cwd, runtime.abort.signal)
    bound.forEach(({ scope, value, ctx }) => {
      if (runtime.observations.get(scope.conversationId) !== value || resolveForgeContext(runtime.resources, runtime.abort, scope).binding?.id !== ctx.binding?.id) return
      const result = results.get(forgeReferenceKey(ctx.binding!.ref!))
      if (result) applyObservation(value, result)
    })
  }
}

const pollForge = (runtime: ForgeRuntime, state: PollerState): Promise<void> => {
  if (state.polling) return state.polling
  const work = (async (): Promise<void> => {
    const now = Date.now()
    const scopes = activeScopes(state)
    const due = collectDueObservations(runtime, scopes, now)
    due.forEach(({ value }) => {
      value.refreshing = true
    })
    if (due.length) runtime.listeners.notify()
    await Promise.all(due.map((entry) => refreshDueObservation(runtime, entry)))
    await fetchBoundObservations(runtime, due)
    if (due.length) runtime.listeners.notify()
    if (!state.consumers.size && state.timer) {
      clearInterval(state.timer)
      state.timer = undefined
    }
  })()
  state.polling = work.finally(() => {
    state.polling = undefined
  })
  return state.polling
}

const refreshForge = async (runtime: ForgeRuntime, state: PollerState, scope: ForgeScope): Promise<ForgeView> => {
  resolveForgeContext(runtime.resources, runtime.abort, scope)
  if (state.polling) await state.polling
  const id = `refresh:${scope.conversationId}`
  state.consumers.set(id, { scope, expires: Date.now() + 30000 })
  ensureObservation(runtime, scope).due = 0
  try {
    await pollForge(runtime, state)
  } finally {
    state.consumers.delete(id)
  }
  return buildForgeView(runtime, scope)
}

const watchForge = async (runtime: ForgeRuntime, state: PollerState, input: ForgeScope & { watchId: string; active: boolean }): Promise<ForgeView> => {
  resolveForgeContext(runtime.resources, runtime.abort, input)
  if (input.active) {
    if (state.consumers.size >= 64 && !state.consumers.has(input.watchId)) throw new ForgeError('unavailable', 'Forge 订阅已达上限。')
    state.consumers.set(input.watchId, { scope: input, expires: Date.now() + 25000 })
    state.timer ??= setInterval(() => {
      void pollForge(runtime, state).catch(() => {})
    }, 1000)
    // Let concurrent panels join this host batch before the first refresh.
    setTimeout(() => {
      if (!runtime.abort.signal.aborted && state.consumers.has(input.watchId)) void pollForge(runtime, state).catch(() => {})
    }, 20).unref()
  } else {
    const consumer = state.consumers.get(input.watchId)
    if (consumer?.scope.conversationId === input.conversationId) state.consumers.delete(input.watchId)
    if (!state.consumers.size && state.timer) {
      clearInterval(state.timer)
      state.timer = undefined
    }
  }
  return buildForgeView(runtime, input)
}

/** Create the polling and watch controller for one Forge service instance. */
export const createForgePoller = (runtime: ForgeRuntime): ForgePoller => {
  const state: PollerState = { consumers: new Map() }
  return {
    poll: () => pollForge(runtime, state),
    refresh: (scope) => refreshForge(runtime, state, scope),
    watch: (input) => watchForge(runtime, state, input),
    stop: () => {
      if (state.timer) clearInterval(state.timer)
      state.timer = undefined
      state.consumers.clear()
    },
    pending: () => state.polling,
  }
}

/** Abort in-flight Forge work, clear listeners and wait for polling and active actions to settle. */
export const closeForge = async (runtime: ForgeRuntime, poller: ForgePoller): Promise<void> => {
  runtime.abort.abort()
  poller.stop()
  runtime.listeners.clear()
  await Promise.allSettled([poller.pending(), ...[...runtime.actions.values()].map((action) => action.work)])
  runtime.observations.clear()
}
