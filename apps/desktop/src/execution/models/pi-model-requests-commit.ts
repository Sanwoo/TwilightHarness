/** Message commit, failure recovery, dispatch acknowledgement and credential checks for Pi model requests. */
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { BlobRef } from '@workspace/shared/common'
import type { TurnOutcome } from '@workspace/shared/tasks'
import { rawLogMessageId } from '../../sessions/history-message.ts'
import { inboxMessageSource, recordInboxDispatch } from '../../sessions/inbox-execution.ts'
import { readReportedUsage } from '../agent/pi-observability.ts'
import type { PiLifecycle } from '../agent/pi-lifecycle.ts'
import { committedPiTranscript, pendingPiCalls } from '../agent/pi-recovery.ts'
import type { PiOperation, PiReply, PiResponse } from '../runtime/runtime-protocol.ts'
import { toolReply as reply } from '../tools/pi-content-tools.ts'
import { createLifecycleContext } from './pi-model-requests-inputs.ts'
import type { ModelRequestContext, ModelRequestEvent } from './pi-model-requests-contract.ts'
import { recoverModelRequest } from './pi-request-retry.ts'
import { canonicalJson } from '@workspace/shared/common'
import type { PiActorState } from '../agent/pi-actor.ts'

const resolveCommitOutcome = (ctx: ModelRequestContext, operation: Extract<PiOperation, { kind: 'message' }>, message: AgentMessage, committed: boolean): TurnOutcome => {
  if (ctx.signal.aborted || (message.role === 'assistant' && message.stopReason === 'aborted')) return ctx.cancellationOutcome()
  if (message.role === 'assistant' && message.stopReason === 'length') return 'length'
  if (operation.failed) return 'error'
  return committed ? 'completed' : 'empty'
}

const resolveFinalText = (operation: Extract<PiOperation, { kind: 'message' }>, message: AgentMessage): string | undefined => {
  if (!operation.failed && operation.requestId && message.role === 'assistant' && message.stopReason === 'stop')
    return message.content
      .flatMap((part): string[] => (part.type === 'text' ? [part.text] : []))
      .join('\n')
      .trim()
  return undefined
}

interface CommitStateFacts {
  operation: Extract<PiOperation, { kind: 'message' }>
  committed: boolean
  outcome: TurnOutcome
  usage: ReturnType<typeof readReportedUsage>
  response: BlobRef | undefined
  refs: BlobRef[]
  responseRecord: BlobRef | undefined
  messageId: string
}

const updateCommitState = (actorId: string, saved: PiActorState, facts: CommitStateFacts): PiActorState => {
  const { operation, committed, outcome, usage, response, refs, responseRecord, messageId } = facts
  const reservation = saved.reservations?.find((row): boolean => row.requestId === operation.requestId && row.actorId === actorId)
  const final = reservation?.status === 'reserved' && operation.outputTokens !== undefined
  const tokens = operation.outputTokens ?? 0
  return {
    ...saved,
    usage: { requests: saved.usage.requests, outputTokens: saved.usage.outputTokens + (final ? tokens : 0) },
    ...(saved.reservations
      ? {
          reservations: saved.reservations.map((row) => {
            if (row !== reservation || !final) return row
            const { response: _response, ...rest } = row
            return {
              ...rest,
              ...(committed ? { messageId } : {}),
              ...(row.timing ? { timing: { ...row.timing, endedAt: Date.now() } } : {}),
              ...(usage ? { usage } : {}),
              ...(responseRecord ? { response: responseRecord } : {}),
              outcome,
              status: committed ? ('completed' as const) : ('failed' as const),
            }
          }),
        }
      : {}),
    messages: [...saved.messages, ...refs],
    agent: response && final && committed ? { ...saved.agent, draft: response } : saved.agent,
  }
}

const buildCommitEvent = (
  ctx: ModelRequestContext,
  operation: Extract<PiOperation, { kind: 'message' }>,
  message: AgentMessage,
  committed: boolean,
  outcome: TurnOutcome,
  messageId: string,
  inputSource: ReturnType<typeof inboxMessageSource>,
): ModelRequestEvent => {
  const stepId = ctx.state().agent.execution?.stepId
  return {
    type: committed ? 'message/committed' : 'attempt/end',
    ...(stepId !== undefined ? { stepId } : {}),
    ...(operation.requestId ? { attemptId: operation.requestId, outcome } : {}),
    ...(committed ? { messageId } : {}),
    role: message.role,
    source:
      message.role === 'assistant'
        ? 'model'
        : message.role === 'toolResult'
          ? 'tool'
          : message.role === 'user' && (!inputSource || inputSource.kind === 'user' || inputSource.kind === 'user-question-reply')
            ? 'user'
            : 'runtime',
  }
}

/** Commit a Runtime message transaction, preserving retry failure markers and model draft ownership. */
export const commitMessage = async (ctx: ModelRequestContext, operation: Extract<PiOperation, { kind: 'message' }>, message: AgentMessage): Promise<boolean> => {
  const usage = readReportedUsage(operation.text)
  const committed =
    committedPiTranscript([message]).length > 0 &&
    !(ctx.signal.aborted && message.role === 'assistant') &&
    (message.role !== 'toolResult' || pendingPiCalls(ctx.transcript(ctx.state())).some((call) => call.id === message.toolCallId && call.name === message.toolName))
  const outcome = resolveCommitOutcome(ctx, operation, message, committed)
  const finalText = resolveFinalText(operation, message)
  const response = finalText ? ctx.blob(finalText) : undefined
  const refs = committed ? ctx.segments(operation.text + '\n') : []
  const responseRecord = operation.requestId ? ctx.blob(operation.text) : undefined
  const messageId = rawLogMessageId(message.role === 'assistant' ? 'assistant' : 'message', operation.text)
  const previousReservation = ctx.state().reservations?.find((row) => row.requestId === operation.requestId && row.actorId === ctx.actorId)
  const inputSource = inboxMessageSource(ctx.resources, ctx.task.taskId, message)
  const facts: CommitStateFacts = { operation, committed, outcome, usage, response, refs, responseRecord, messageId }
  await ctx.save(
    (saved): PiActorState => updateCommitState(ctx.actorId, saved, facts),
    !committed && previousReservation?.status === 'failed' ? undefined : buildCommitEvent(ctx, operation, message, committed, outcome, messageId, inputSource),
  )
  if (message.role === 'assistant' && ctx.resources.plugins) {
    const cwd = ctx.resources.conversations.find(ctx.task.taskId)?.cwd ?? ctx.resources.projectSnapshot(ctx.task.projectId)?.folder?.path ?? ''
    await ctx.resources.plugins
      .runHooks(
        'PostModelRequest',
        {
          session_id: ctx.sessionId,
          cwd,
          turn_id: ctx.turnId,
          ...(operation.requestId ? { request_id: operation.requestId } : {}),
          outcome,
          committed,
        },
        { signal: ctx.signal },
      )
      .catch((): void => {})
  }
  return committed
}

/** Reject an over-limit model output while retaining its reservation for review. */
export const rejectOutput = async (ctx: ModelRequestContext, requestId: string): Promise<void> => {
  const stepId = ctx.state().agent.execution?.stepId
  await ctx.save(
    (value): PiActorState => ({
      ...value,
      phase: 'requires_review',
      ...(value.reservations ? { reservations: value.reservations.map((row) => (row.requestId === requestId ? { ...row, status: 'failed', outcome: 'length' } : row)) } : {}),
      agent: { ...value.agent, status: 'stopped', notice: '模型输出超过硬上限；保留请求记录，停止后续工具。' },
    }),
    { type: 'step/end', ...(stepId !== undefined ? { stepId } : {}), attemptId: requestId, outcome: 'length' },
  )
}

/** End a failed attempt and await the lifecycle retry or cancellation decision. */
export const requestError = async (ctx: ModelRequestContext, operation: Extract<PiOperation, { kind: 'request-error' }>): Promise<PiReply> => {
  const reservation = ctx.state().reservations?.find((row) => row.requestId === operation.requestId && row.actorId === ctx.actorId)
  if (!reservation) throw new Error('Unknown failed attempt')
  const response = ctx.blob(operation.text)
  const usage = readReportedUsage(operation.text)
  await ctx.save(
    (value) => ({
      ...value,
      usage: { ...value.usage, outputTokens: value.usage.outputTokens + (reservation.status === 'reserved' ? (usage?.output ?? 0) : 0) },
      ...(value.reservations
        ? {
            reservations: value.reservations.map((row) => {
              if (row.requestId !== operation.requestId) return row
              const { usage: _usage, ...rest } = row
              return {
                ...rest,
                response,
                ...(usage ? { usage } : {}),
                status: 'failed',
                outcome: ctx.signal.aborted ? ctx.cancellationOutcome() : 'error',
                ...(row.timing ? { timing: { ...row.timing, endedAt: Date.now() } } : {}),
              }
            }),
          }
        : {}),
    }),
    {
      type: 'attempt/end',
      ...(reservation.stepId !== undefined ? { stepId: reservation.stepId } : {}),
      attemptId: operation.requestId,
      outcome: ctx.signal.aborted ? ctx.cancellationOutcome() : 'error',
    },
  )
  if (ctx.signal.aborted || operation.recover === false) return { ...reply('Attempt ended', true, true), retry: false }
  let decision: Awaited<ReturnType<PiLifecycle['requestError']>>
  try {
    const input = { ...createLifecycleContext(ctx, undefined, operation.requestId), error: operation.text, failure: operation.failure }
    ctx.recovery =
      input.failure?.code === 'CONTEXT_OVERFLOW' ? ctx.lifecycle.requestError(input) : recoverModelRequest(input, () => ctx.lifecycle.requestError(input), ctx.record, ctx.gate, ctx.retryTiming)
    decision = await ctx.recovery
  } catch (error: unknown) {
    if (!ctx.signal.aborted) throw error
    return { ...reply('Cancelled', true, true), retry: false }
  } finally {
    ctx.recovery = undefined
  }
  const retry = decision === 'retry' && !ctx.signal.aborted
  return { ...reply('Recovery settled', !retry, !retry), retry }
}

/** Record dispatch of an already-invoked outbound reservation once. */
export const dispatch = async (ctx: ModelRequestContext, operation: Extract<PiOperation, { kind: 'dispatch' }>): Promise<PiReply> => {
  // This reports an outbound call already invoked by Runtime, including one interrupted by stop.
  const reservation = ctx.state().reservations?.find((row) => row.requestId === operation.requestId)
  if (!reservation || reservation.status !== 'reserved' || reservation.actorId !== ctx.actorId || reservation.attempt !== ctx.actorAttempt) throw new Error('Unknown outbound request')
  if (reservation.dispatchedAt === undefined)
    await ctx.save(
      (value) => ({
        ...value,
        ...(value.reservations ? { reservations: value.reservations.map((row) => (row.requestId === operation.requestId ? { ...row, dispatchedAt: Date.now() } : row)) } : {}),
      }),
      { type: 'request/dispatched', ...(reservation.stepId !== undefined ? { stepId: reservation.stepId } : {}), attemptId: operation.requestId },
    )
  if (!ctx.childId && ctx.resources.conversations) await recordInboxDispatch(ctx.resources, ctx.task, operation.requestId)
  return reply('Request dispatched')
}

/** Return the current model key only after role, authority and stable selection checks. */
export const credentials = async (ctx: ModelRequestContext): Promise<PiResponse> => {
  await ctx.gate()
  if ((ctx.initialChild?.work?.subagent?.authorization ?? ctx.task.authorization)?.modelSend === false) throw new Error('Model authority not inherited')
  if (ctx.state().agent!.mode !== 'real') throw new Error('Fake run cannot access credentials')
  const selection = ctx.state().agent!.model
  const model = ctx.resources.models?.resolve(selection).model
  const key = await ctx.resources.runtimeKey(ctx.resources.scope, ctx.task.projectId, selection)
  await ctx.gate()
  if (
    canonicalJson(ctx.state().agent!.model ?? null) !== canonicalJson(selection ?? null) ||
    (ctx.resources.models && canonicalJson(ctx.resources.models.resolve(selection).model) !== canonicalJson(model))
  )
    throw new Error('Model selection changed while reading credentials')
  const reasoningEffort = selection?.reasoningEffort ?? model?.reasoningCapability?.default
  return {
    kind: 'credentials',
    text: '',
    stop: false,
    isError: false,
    key,
    ...(model ? { model, ...(reasoningEffort ? { reasoningEffort } : {}) } : {}),
  }
}
