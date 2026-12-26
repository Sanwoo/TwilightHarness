/** Turn and settle boundary verification, commit projection and post-boundary lifecycle transitions. */
import type { BlobRef } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import { taskTerminal } from '@workspace/shared/tasks'
import type { PiOperation, PiReply, PiResponse } from '../runtime/runtime-protocol.ts'
import { toolReply as reply } from '../tools/pi-content-tools.ts'
import { captureInputs } from './input-dependencies.ts'
import type { PiActorState } from './pi-actor.ts'
import { brokerCapabilities, brokerVerifyHistory } from './pi-broker-authority.ts'
import { boundarySettlement, boundaryTurnOutcome } from './pi-boundary.ts'
import type { PiBrokerContext } from './pi-broker-contract.ts'
import { brokerCancellationOutcome, brokerEndTurn, brokerRootState, brokerSegments, brokerState, brokerTranscript, recordBrokerEvent, saveBrokerState } from './pi-broker-core.ts'
import { committedPiTranscript } from './pi-recovery.ts'
import { verifyPiCompletion } from './pi-verifier.ts'

type BoundaryOperation = Extract<PiOperation, { kind: 'turn' | 'settle' }>

const collectBoundarySteering = async (ctx: PiBrokerContext, operation: BoundaryOperation, entered: NonNullable<PiReply['steering']>, inputIds: string[]): Promise<PiReply | undefined> => {
  if (operation.kind !== 'turn' || operation.failed || ctx.signal.aborted) return undefined
  const inputs = await ctx.requests!.prepareStepInputs(!ctx.flags.concluded)
  if (inputs.kind === 'blocked') return inputs.reply
  entered.push(...inputs.steering)
  inputIds.push(...inputs.inputIds)
  return undefined
}

const checkCompletion = (ctx: PiBrokerContext, value: PiActorState): boolean => {
  try {
    verifyPiCompletion(ctx.registry, value, ctx.childId ?? null, ctx.resources.projectSnapshot(ctx.task.projectId), (ref): string => ctx.resources.readArtifact(ctx.task.projectId, ref))
    return true
  } catch {
    return false
  }
}

const verifyDraftAtBoundary = async (ctx: PiBrokerContext): Promise<boolean> => {
  try {
    await ctx.admit()
    brokerVerifyHistory(ctx, brokerRootState(ctx))
    await brokerCapabilities(ctx)
    return checkCompletion(ctx, brokerState(ctx))
  } catch {
    return false
  }
}

const boundaryWaitingForChildren = (ctx: PiBrokerContext, value: PiActorState): boolean => {
  const ownChildren = value.children.filter((child) => child.work?.parentId === ctx.actorId && (!ctx.childId || child.work.parentAttempt === ctx.actorAttempt) && (ctx.childId || !child.work.subagent))
  return (
    ownChildren.some((child) => !taskTerminal(child.phase) && !(child.work?.subagent && child.phase === 'paused')) ||
    (!!ctx.initialChild?.work?.subagent && ctx.activations.awaitingChildren(value, ctx.actorId)) ||
    !!value.delegation?.batches.some((batch) => batch.children.length > 0 && !batch.join)
  )
}

const waitingChildrenState = (ctx: PiBrokerContext, value: PiActorState, context: BlobRef[] | null): PiActorState => ({
  ...value,
  phase: 'running',
  agent: {
    ...value.agent,
    status: 'waiting_children',
    ...(context ? { context, checkpointMessages: value.messages.length, contextVersion: value.agent.contextVersion + 1 } : {}),
  },
  ...(value.runs ? { runs: value.runs.map((run) => (run.runId === ctx.runId ? { ...run, endedAt: Date.now(), status: 'waiting_children' } : run)) } : {}),
})

const boundaryNotice = (boundary: ReturnType<typeof boundarySettlement>, operation: BoundaryOperation, agent: PiActorState['agent']): string =>
  boundary.unfinished && boundary.failed
    ? operation.failed && agent.mode === 'real'
      ? agent.notice || agent.compaction?.error || '模型调用失败，请检查模型、Key 或网络后重试。文件与历史仍可用。'
      : '本次 Run 未产生有效回复，请检查错误或补充任务要求；不会把 agent_end 当作成功。'
    : agent.notice

const applyBoundarySettlement = (
  ctx: PiBrokerContext,
  value: PiActorState,
  operation: BoundaryOperation,
  input: { boundary: ReturnType<typeof boundarySettlement>; entered: NonNullable<PiReply['steering']>; enteredInputIds: string[]; context: BlobRef[] | null },
): PiActorState => ({
  ...value,
  ...(operation.kind === 'settle' && value.runs ? { runs: value.runs.map((run) => (run.runId === ctx.runId ? { ...run, endedAt: Date.now(), status: input.boundary.runStatus } : run)) } : {}),
  phase: input.boundary.phase,
  agent: {
    ...value.agent!,
    status: input.boundary.status,
    ...(input.entered.length ? { draft: null } : {}),
    ...(input.enteredInputIds.length
      ? {
          inputIds: [...new Set([...ctx.allowedInputs, ...input.enteredInputIds])],
          inputs: captureInputs(value, ctx.resources.projectSnapshot(ctx.task.projectId), input.enteredInputIds),
        }
      : {}),
    ...(input.context ? { context: input.context, checkpointMessages: value.messages.length, contextVersion: value.agent!.contextVersion + 1 } : {}),
    ...(operation.kind === 'settle'
      ? {
          completion: {
            modelEnded: true,
            subtasksTerminal: value.children.every((child): boolean => taskTerminal(child.phase)),
            verified: input.boundary.completed,
            delivery: 'unconfirmed' as const,
          },
        }
      : {}),
    notice: boundaryNotice(input.boundary, operation, value.agent!),
  },
})

const buildBoundaryUpdate = (
  ctx: PiBrokerContext,
  value: PiActorState,
  operation: BoundaryOperation,
  entered: NonNullable<PiReply['steering']>,
  enteredInputIds: string[],
  context: BlobRef[] | null,
  verificationFailed: boolean,
): PiActorState => {
  if (operation.kind === 'settle' && value.agent.pendingInputs.length && value.phase === 'running') return { ...value, agent: { ...value.agent, status: 'idle', draft: null } }
  const waitingForChildren = boundaryWaitingForChildren(ctx, value)
  if ((operation.kind === 'settle' || (operation.kind === 'turn' && operation.noProgress)) && !operation.failed && !ctx.signal.aborted && waitingForChildren)
    return waitingChildrenState(ctx, value, context)
  let failed = verificationFailed
  if (operation.kind === 'settle' && value.agent!.draft && !failed) {
    try {
      brokerVerifyHistory(ctx, brokerRootState(ctx))
      failed = !checkCompletion(ctx, value)
    } catch {
      failed = true
    }
  }
  const boundary = boundarySettlement(value, operation, {
    concluded: ctx.flags.concluded,
    verificationFailed: failed,
    aborted: ctx.signal.aborted,
    entered: entered.length > 0,
    waitingForChildren,
  })
  return applyBoundarySettlement(ctx, value, operation, { boundary, entered, enteredInputIds, context })
}

const finalizeSettleBoundary = async (ctx: PiBrokerContext, saved: PiActorState): Promise<void> => {
  if (saved.phase === 'paused') await recordBrokerEvent(ctx, { type: 'turn/status', status: 'idle' })
  else if (ctx.signal.aborted || saved.phase === 'cancelled') await brokerEndTurn(ctx, brokerCancellationOutcome(ctx))
  else if (['completed', 'requires_review'].includes(saved.phase)) {
    const outcome =
      saved.phase === 'completed' ? (saved.tools.some((tool) => !tool.actorId || tool.actorId === ctx.actorId) ? 'tool_completed' : 'completed') : (saved.agent.execution?.stepOutcome ?? 'error')
    await brokerEndTurn(ctx, outcome === 'completed' && saved.phase !== 'completed' ? 'error' : outcome)
  } else await recordBrokerEvent(ctx, { type: 'turn/status', status: 'idle' })
}

/** Run Stop hooks at a turn boundary; a continue decision injects one steering round per turn. */
export const applyStopHookContinuation = async (
  ctx: PiBrokerContext,
  operation: Extract<PiOperation, { kind: 'turn' }>,
  entered: NonNullable<PiReply['steering']>,
  hasDraft = false,
): Promise<void> => {
  if (operation.stopReason !== 'stop' || operation.failed || ctx.signal.aborted || entered.length || ctx.flags.stopContinuedTurn === ctx.turnId || !ctx.resources.plugins) return
  const cwd = ctx.resources.conversations.find(ctx.task.taskId)?.cwd ?? ctx.resources.projectSnapshot(ctx.task.projectId)?.folder?.path ?? ''
  try {
    const stop = await ctx.resources.plugins.runHooks(
      'Stop',
      {
        session_id: ctx.sessionId,
        cwd,
        turn_id: ctx.turnId,
        outcome: boundaryTurnOutcome(operation, ctx.signal.aborted, brokerCancellationOutcome(ctx), hasDraft),
        stop_hook_active: false,
      },
      { signal: ctx.signal },
    )
    if (stop.continueReason !== undefined && !ctx.signal.aborted) {
      ctx.flags.stopContinuedTurn = ctx.turnId
      entered.push({ id: randomUUID(), text: `插件 Stop Hook 要求继续：${stop.continueReason}`.slice(0, 2000), timestamp: Date.now() })
    }
  } catch (error: unknown) {
    if (ctx.signal.aborted) throw error
    // Stop hook failure is fail-open and must not break settlement.
  }
}

/** Save one turn or settle boundary after verification, then finalize the matched settle lifecycle. */
export const settleBrokerBoundary = async (ctx: PiBrokerContext, operation: BoundaryOperation): Promise<PiResponse> => {
  const entered: NonNullable<PiReply['steering']> = []
  const enteredInputIds: string[] = []
  const blocked = await collectBoundarySteering(ctx, operation, entered, enteredInputIds)
  if (blocked) return blocked
  if (operation.kind === 'turn') await applyStopHookContinuation(ctx, operation, entered, !!brokerState(ctx).agent.draft)
  let verificationFailed = false
  if (operation.kind === 'settle' && brokerState(ctx).agent.draft) verificationFailed = !(await verifyDraftAtBoundary(ctx))
  if (operation.kind === 'turn') {
    const current = brokerState(ctx)
    const outcome = boundaryTurnOutcome(operation, ctx.signal.aborted, brokerCancellationOutcome(ctx), !!current.agent.draft)
    const stepId = current.agent.execution?.stepId
    await recordBrokerEvent(ctx, { type: 'step/end', ...(stepId !== undefined ? { stepId } : {}), outcome })
  }
  const context = operation.kind === 'turn' ? brokerSegments(ctx, JSON.stringify(committedPiTranscript(brokerTranscript(ctx, brokerState(ctx))))) : null
  const saved = await saveBrokerState(ctx, (value): PiActorState => buildBoundaryUpdate(ctx, value, operation, entered, enteredInputIds, context, verificationFailed))
  if (operation.kind === 'settle') await finalizeSettleBoundary(ctx, saved)
  for (const id of enteredInputIds) if (!ctx.allowedInputs.includes(id)) ctx.allowedInputs.push(id)
  return {
    ...reply('Boundary saved', saved.phase !== 'running' || saved.agent!.status === 'stopped' || saved.agent!.status === 'waiting_children'),
    ...(operation.kind === 'turn' ? { context: JSON.stringify(committedPiTranscript(brokerTranscript(ctx, saved))) } : {}),
    ...(entered.length ? { steering: entered } : {}),
  }
}
