/** Concrete model-request and tool-batch dependency wiring for one Pi broker context. */
import { createPiModelRequests } from '../models/pi-model-requests.ts'
import type { PiModelRequests } from '../models/pi-model-requests-contract.ts'
import { createPiToolBatch, type PiToolBatch } from './pi-tool-batch.ts'
import { brokerBlocked, brokerCapabilities, brokerGate, brokerPermits, brokerPermissions } from './pi-broker-authority.ts'
import type { PiActorChange, PiActorState } from './pi-actor.ts'
import type { BrokerEvent, PiBrokerContext } from './pi-broker-contract.ts'
import { brokerBlob, brokerCancellationOutcome, brokerCorrections, brokerRootState, brokerSegments, brokerState, brokerTranscript, recordBrokerEvent, saveBrokerState } from './pi-broker-core.ts'

/** Wire model request state, lifecycle and commit callbacks to the broker context. */
export const createBrokerModelRequests = (ctx: PiBrokerContext): PiModelRequests =>
  createPiModelRequests({
    resources: ctx.resources,
    task: ctx.task,
    childId: ctx.childId,
    initialChild: ctx.initialChild,
    actorId: ctx.actorId,
    actorAttempt: ctx.actorAttempt,
    sessionId: ctx.sessionId,
    turnId: ctx.turnId,
    runId: ctx.runId,
    signal: ctx.signal,
    skills: ctx.skills,
    role: ctx.role,
    lifecycle: ctx.lifecycle,
    evaluation: ctx.evaluation,
    retryTiming: ctx.retryTiming,
    state: () => brokerState(ctx),
    save: (update, event, beforeCommit) => saveBrokerState(ctx, update, event, beforeCommit),
    record: (event) => recordBrokerEvent(ctx, event),
    gate: (completedStep) => brokerGate(ctx, completedStep),
    permissions: () => brokerPermissions(ctx),
    capabilities: () => brokerCapabilities(ctx),
    transcript: (value) => brokerTranscript(ctx, value),
    blob: (text) => brokerBlob(ctx, text),
    segments: (text) => brokerSegments(ctx, text),
    blocked: () => brokerBlocked(ctx),
    cancellationOutcome: () => brokerCancellationOutcome(ctx),
  })

/** Wire tool batch admission, execution and lifecycle callbacks to the broker context. */
export const createBrokerToolBatch = (ctx: PiBrokerContext): PiToolBatch =>
  createPiToolBatch({
    resources: ctx.resources,
    task: ctx.task,
    state: () => brokerState(ctx),
    save: (update: (value: PiActorState) => PiActorChange, event?: BrokerEvent, beforeCommit?: () => void) => saveBrokerState(ctx, update, event, beforeCommit),
    gate: (completedStep = false) => brokerGate(ctx, completedStep),
    signal: ctx.signal,
    corrections: () => brokerCorrections(ctx),
    role: ctx.role,
    allowedInputs: ctx.allowedInputs,
    blob: (text) => brokerBlob(ctx, text),
    sessionId: ctx.sessionId,
    turnId: ctx.turnId,
    registry: ctx.registry,
    permits: (name) => brokerPermits(ctx, name),
    lifecycle: ctx.lifecycle,
    lifecycleContext: () => ctx.requests!.lifecycleContext(),
    evaluation: ctx.evaluation,
    rootState: () => brokerRootState(ctx),
    permissions: () => brokerPermissions(ctx),
    skills: ctx.skills,
    step: ctx.step,
    actorId: ctx.actorId,
    actorAttempt: ctx.actorAttempt,
    activations: ctx.activations,
    ...(ctx.childId !== undefined ? { childId: ctx.childId } : {}),
    questionConfig: ctx.questionConfig,
    allowParallelInProgress: ctx.allowParallelInProgress,
    runId: ctx.runId,
    capabilities: () => brokerCapabilities(ctx),
    browserFactory: ctx.browserFactory,
    concluded: () => ctx.flags.concluded,
    conclude: (): void => {
      ctx.flags.concluded = true
    },
  })
