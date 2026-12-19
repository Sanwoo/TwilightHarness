/**
 * Module: execution/agent/pi-tool-batch-intents
 * Responsibility: durable tool-call intent admission, identity reuse checks and ordered tool ledger rows.
 * Boundary: content stays in artifacts; state mutations go only through the host save callback.
 */
import { randomUUID } from 'node:crypto'
import type { TaskState } from '@workspace/shared/tasks'
import type { PiOperation } from '../runtime/runtime-protocol.ts'
import type { Call } from '../tools/pi-tool-execution.ts'
import { samePiArguments } from './pi-recovery.ts'
import type { ToolBatchIntent, ToolBatchState } from './pi-tool-batch-state.ts'

/** Ensure one admitted call has a durable intent artifact, reusing exact previously committed identity. */
export const ensureToolIntent = async (state: ToolBatchState, call: Call): Promise<ToolBatchIntent> => {
  const { options } = state
  const existing = state.intents.get(call.id)
  if (existing) {
    if (existing.name !== call.name || !samePiArguments(existing.args, call.arguments)) throw new Error('Tool call identity reused')
    return existing
  }
  const previous = options.state().tools.find((tool) => {
    if (tool.actorId !== options.actorId || tool.attempt !== options.actorAttempt) return false
    const old = JSON.parse(options.resources.readArtifact(options.task.projectId, tool.intent)) as PiOperation
    return old.kind === 'intent' && old.callId === call.id
  })
  const args = JSON.stringify(call.arguments)
  if (previous) {
    const old = JSON.parse(options.resources.readArtifact(options.task.projectId, previous.intent)) as Extract<PiOperation, { kind: 'intent' }>
    if (old.name !== call.name || !samePiArguments(old.args, call.arguments)) throw new Error('Tool call identity reused')
    const intent = { id: previous.id, name: call.name, args }
    state.intents.set(call.id, intent)
    return intent
  }
  const intent = { id: randomUUID(), name: call.name, args }
  const ref = options.blob(JSON.stringify({ kind: 'intent', callId: call.id, name: call.name, args }))
  const sourceIndex = state.calls.findIndex((entry) => entry.id === call.id)
  const later = new Set(
    sourceIndex < 0
      ? []
      : state.calls.slice(sourceIndex + 1).flatMap((entry) => {
          const pendingIntent = state.intents.get(entry.id)
          return pendingIntent ? [pendingIntent.id] : []
        }),
  )
  await options.save((value) => {
    const position = value.tools.findIndex((row) => later.has(row.id))
    const row: TaskState['tools'][number] = {
      id: intent.id,
      actorId: options.actorId,
      attempt: options.actorAttempt,
      ...(call.parentCallId
        ? {
            ...(call.rootCallId !== undefined ? { rootCallId: call.rootCallId } : {}),
            parentCallId: call.parentCallId,
          }
        : {}),
      timing: { runId: options.runId, startedAt: Date.now() },
      intent: ref,
      result: null,
    }
    return { ...value, tools: position < 0 ? [...value.tools, row] : [...value.tools.slice(0, position), row, ...value.tools.slice(position)], control: { ...value.control!, in_flight: true } }
  })
  state.intents.set(call.id, intent)
  return intent
}
