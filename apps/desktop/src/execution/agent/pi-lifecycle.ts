import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { LifecycleRecord, ModelRoute, ModelFailure, TaskState, ToolResult } from '@workspace/shared'
import type { SessionJournal } from '../../sessions/session-journal.ts'
import type { ToolContext } from '../../tools/tool-registry.ts'

export interface ToolLifecycleContext extends RequestLifecycleContext {
  tool: ToolContext
  name: string
  args: unknown
}

export interface RequestLifecycleContext {
  sessionId: string
  turnId: string
  stepId?: string
  attemptId?: string
  model?: ModelRoute
  context: AgentMessage[]
  signal: AbortSignal
  state: TaskState
  checkpoint: (stage: 'beforeTurn' | 'afterTurn') => Promise<void>
}
type Recovery = 'retry' | 'fail' | undefined
export interface RequestErrorContext extends RequestLifecycleContext {
  error: string
  failure?: ModelFailure
}
interface Stages {
  beforeExecute: (input: ToolLifecycleContext) => Promise<void>
  afterExecute: (input: ToolLifecycleContext & { result: ToolResult }) => Promise<void>
  beforeTurn: (input: RequestLifecycleContext) => Promise<void>
  afterTurn: (input: RequestLifecycleContext) => Promise<void>
  modelSelection: (input: RequestLifecycleContext) => Promise<void>
  prepareRequest: (input: RequestLifecycleContext) => Promise<AgentMessage[] | void>
  requestError: (input: RequestErrorContext) => Promise<Recovery>
  retryRequest: (input: RequestErrorContext) => Promise<Recovery>
}
export interface PiLifecycle {
  beforeTool: (input: ToolLifecycleContext) => Promise<void>
  afterTool: (input: ToolLifecycleContext & { result: ToolResult }) => Promise<void>
  on: <K extends keyof Stages>(stage: K, handler: Stages[K]) => () => void
  read: (sessionId: string, after?: number) => LifecycleRecord[]
  subscribe: (listener: (record: LifecycleRecord) => void | Promise<void>) => () => void
  stage: (stage: 'beforeTurn' | 'afterTurn' | 'modelSelection', input: RequestLifecycleContext) => Promise<void>
  prepareRequest: (input: RequestLifecycleContext) => Promise<AgentMessage[]>
  requestError: (input: RequestErrorContext) => Promise<Recovery>
}

/** Awaited extension stages are separate from durable, non-blocking observation. */
export const createPiLifecycle = (journal?: SessionJournal): PiLifecycle => {
  const handlers: { [K in keyof Stages]: Set<Stages[K]> } = {
    beforeExecute: new Set(),
    afterExecute: new Set(),
    beforeTurn: new Set([async (input): Promise<void> => input.checkpoint('beforeTurn')]),
    afterTurn: new Set([async (input): Promise<void> => input.checkpoint('afterTurn')]),
    modelSelection: new Set(),
    prepareRequest: new Set(),
    requestError: new Set(),
    retryRequest: new Set(),
  }
  return {
    beforeTool: async (input): Promise<void> => {
      for (const handler of handlers.beforeExecute) {
        input.signal.throwIfAborted()
        await handler(input)
      }
      input.signal.throwIfAborted()
    },
    afterTool: async (input): Promise<void> => {
      for (const handler of handlers.afterExecute) await handler(input)
    },
    on: (stage, handler) => {
      handlers[stage].add(handler)
      return (): void => {
        handlers[stage].delete(handler)
      }
    },
    read: (sessionId, after) =>
      journal
        ?.events(sessionId, after)
        .flatMap((record): LifecycleRecord[] =>
          record.operations.flatMap((operation): LifecycleRecord[] =>
            operation.type === 'domain/event' && operation.data.namespace === 'harness.lifecycle' ? [{ seq: record.seq, time: record.time, event: operation.data }] : [],
          ),
        ) ?? [],
    subscribe: (listener) =>
      journal?.subscribe((_session, record): void => {
        for (const operation of record.operations) {
          if (operation.type !== 'domain/event' || operation.data.namespace !== 'harness.lifecycle') continue
          const event = operation.data
          Promise.resolve()
            .then(() => listener({ seq: record.seq, time: record.time, event }))
            .catch((): void => {})
        }
      }) ?? ((): void => {}),
    stage: async (stage, input): Promise<void> => {
      for (const handler of handlers[stage]) {
        // afterTurn observes the settled cancellation fact with the original signal.
        if (stage !== 'afterTurn') input.signal.throwIfAborted()
        await handler(input)
      }
      if (stage !== 'afterTurn') input.signal.throwIfAborted()
    },
    prepareRequest: async (input): Promise<AgentMessage[]> => {
      let context = input.context
      for (const handler of handlers.prepareRequest) {
        input.signal.throwIfAborted()
        context = (await handler({ ...input, context })) ?? context
      }
      input.signal.throwIfAborted()
      return context
    },
    requestError: async (input): Promise<Recovery> => {
      for (const stage of ['requestError', 'retryRequest'] as const) {
        for (const handler of handlers[stage]) {
          input.signal.throwIfAborted()
          const decision = await handler(input)
          input.signal.throwIfAborted()
          if (decision !== undefined) return decision
        }
      }
      return undefined
    },
  }
}
