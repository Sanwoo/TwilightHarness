import type { AgentMessage } from '@earendil-works/pi-agent-core'
import { type BlobRef, parseDto } from '@workspace/shared/common'
import { type LifecycleEvent, type TaskState, type ToolRecovery, TOOL_NOT_STARTED, TOOL_OUTCOME_UNKNOWN, ToolRecoverySchema, toolRecoveryText } from '@workspace/shared/tasks'
import { createHash } from 'node:crypto'
import { Type } from 'typebox'
import { rawLogMessageId } from '../../sessions/history-message.ts'
import { PiReplySchema, type PiReply } from '../runtime/runtime-protocol.ts'
import type { PiActorState } from './pi-actor.ts'
import { committedPiTranscript, pendingPiCalls, piTranscriptSegments, restorePiTranscript, samePiArguments } from './pi-recovery.ts'

type Call = ReturnType<typeof pendingPiCalls>[number]
type TailExecution = NonNullable<PiActorState['agent']['execution']>
interface TailResult {
  call: Call
  row?: TaskState['tools'][number] | undefined
  output: PiReply
  recovery?: ToolRecovery | undefined
  message: AgentMessage
}
export interface PiTailPlan {
  messages: AgentMessage[]
  results: TailResult[]
  events: LifecycleEvent[]
}
const IntentSchema = Type.Object({ kind: Type.Literal('intent'), callId: Type.String({ minLength: 1, maxLength: 256 }), name: Type.String(), args: Type.String() }, { additionalProperties: false })

/** Compute facts from one committed actor prefix; reading artifacts never invokes tools or writes state. */
export const planPiTailRepair = (saved: PiActorState, actorId: string, read: (ref: BlobRef) => string, cause: ToolRecovery['cause'], time?: number): PiTailPlan => {
  const messages = committedPiTranscript(restorePiTranscript(saved.agent, saved.messages, read))
  const execution = saved.agent.execution
  if (!execution || execution.outcome) return { messages, results: [], events: [] }
  const pending = execution.stepOutcome === undefined ? pendingPiCalls(messages) : []
  const pendingIds = new Set(pending.map((call) => call.id))
  const ledger = new Map<string, TaskState['tools'][number]>()
  if (pending.length)
    for (const row of saved.tools.filter((row) => !row.actorId || row.actorId === actorId)) {
      const intent = parseDto(IntentSchema, JSON.parse(read(row.intent)) as unknown)
      if (!pendingIds.has(intent.callId)) continue
      if (ledger.has(intent.callId)) throw new Error('Ambiguous tool ledger identity')
      ledger.set(intent.callId, row)
    }
  const timestamp = time ?? messages.at(-1)?.timestamp ?? 0
  const results = pending.map((call): TailResult => buildTailResult(execution, messages, read, call, ledger.get(call.id), cause, timestamp))
  pendingPiCalls([...messages, ...results.map((result) => result.message)])
  const event = (type: 'step/end' | 'turn/end'): LifecycleEvent => ({
    namespace: 'harness.lifecycle',
    id: `repair-${cause}-${type === 'step/end' ? 'step' : 'turn'}-${createHash('sha256').update(`${execution.sessionId}/${execution.turnId}`).digest('hex')}`,
    sessionId: execution.sessionId,
    turnId: execution.turnId,
    type,
    outcome: cause,
    ...(type === 'step/end' && execution.stepId !== undefined ? { stepId: execution.stepId } : {}),
  })
  return { messages, results, events: [...(execution.stepId && execution.stepOutcome === undefined ? [event('step/end')] : []), event('turn/end')] }
}

const buildTailResult = (
  execution: TailExecution,
  messages: AgentMessage[],
  read: (ref: BlobRef) => string,
  call: Call,
  row: TaskState['tools'][number] | undefined,
  cause: ToolRecovery['cause'],
  timestamp: number,
): TailResult => {
  if (row) {
    const intent = parseDto(IntentSchema, JSON.parse(read(row.intent)) as unknown)
    if (intent.name !== call.name || !samePiArguments(intent.args, call.arguments)) throw new Error('Tool ledger arguments changed')
  }
  const source = messages.find((message) => message.role === 'assistant' && message.content.some((part) => part.type === 'toolCall' && part.id === call.id))!
  const recovery = row?.result
    ? undefined
    : parseDto(ToolRecoverySchema, {
        code: row ? TOOL_OUTCOME_UNKNOWN : TOOL_NOT_STARTED,
        cause,
        callId: call.id,
        messageId: `repair-${createHash('sha256')
          .update(JSON.stringify([execution.sessionId, execution.turnId, call.id, cause]))
          .digest('hex')}`,
        sourceMessageId: rawLogMessageId('assistant', JSON.stringify(source)),
        sourceIndex: source.role === 'assistant' ? source.content.findIndex((part) => part.type === 'toolCall' && part.id === call.id) : 0,
      })
  const output = row?.result ? parseDto(PiReplySchema, JSON.parse(read(row.result)) as unknown) : { text: toolRecoveryText(recovery!), stop: true, isError: true }
  return {
    call,
    row,
    output,
    recovery,
    message: {
      role: 'toolResult',
      toolCallId: call.id,
      toolName: call.name,
      content: output.modelContent ?? [{ type: 'text', text: output.text }],
      isError: output.isError,
      timestamp,
      details: recovery ?? null,
    },
  }
}

/** Materialize planned result artifacts without publishing an actor or granting execution authority. */
export const materializePiTailResults = (saved: PiActorState, plan: PiTailPlan, actorId: string, attempt: number, write: (text: string) => BlobRef): PiActorState => {
  if (!plan.results.length) return saved
  const repaired = plan.results.flatMap(({ call, row, output, recovery }): TaskState['tools'] =>
    recovery
      ? [
          {
            ...(row ?? {
              id: `tool-${recovery.messageId.slice('repair-'.length)}`,
              actorId,
              attempt,
              intent: write(JSON.stringify({ kind: 'intent', callId: call.id, name: call.name, args: JSON.stringify(call.arguments) })),
            }),
            result: write(JSON.stringify(output)),
            isError: true,
            recovery,
          },
        ]
      : [],
  )
  const replacements = new Map(repaired.map((row) => [row.id, row]))
  const tools = saved.tools.map((row) => replacements.get(row.id) ?? row)
  for (const row of repaired.filter((row) => !saved.tools.some((old) => old.id === row.id))) {
    const order = plan.results.findIndex((result) => result.call.id === row.recovery!.callId)
    const next = tools.findIndex((old) => plan.results.slice(order + 1).some((result) => result.row?.id === old.id))
    tools.splice(next < 0 ? tools.length : next, 0, row)
  }
  const refs = plan.results.flatMap(({ message }) => piTranscriptSegments(`${JSON.stringify(message)}\n`, write))
  const context = piTranscriptSegments(JSON.stringify([...plan.messages, ...plan.results.map((result) => result.message)]), write)
  return {
    ...saved,
    tools,
    messages: [...saved.messages, ...refs],
    agent: { ...saved.agent, context, checkpointMessages: saved.messages.length + refs.length, contextVersion: saved.agent.contextVersion + 1 },
  }
}
