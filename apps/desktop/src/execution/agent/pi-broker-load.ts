/** Runtime actor load preparation, saved input replay and response projection for the Pi broker. */
import { createHash } from 'node:crypto'
import type { PiLoad, PiResponse } from '../runtime/runtime-protocol.ts'
import { teamIdentity } from '../../sessions/agent-team.ts'
import { webCapabilities } from '../../capabilities/web/web-tools.ts'
import { captureInputs } from './input-dependencies.ts'
import { activeCapabilities } from './pi-capabilities.ts'
import { todoCapabilities } from '../tools/todo-tool.ts'
import { toolReply as reply } from '../tools/pi-content-tools.ts'
import type { LoadInputs } from '../models/pi-model-requests-contract.ts'
import type { PiActorState } from './pi-actor.ts'
import { brokerCapabilities, brokerGate, brokerPermissions } from './pi-broker-authority.ts'
import type { PiBrokerContext } from './pi-broker-contract.ts'
import { brokerSegments, brokerState, brokerRootState, saveBrokerState } from './pi-broker-core.ts'
import { prepareBroker } from './pi-broker-prepare.ts'

const saveActorLoad = async (ctx: PiBrokerContext): Promise<void> => {
  await saveBrokerState(ctx, (value): PiActorState => ({
    ...value,
    runs: value.runs?.some((run): boolean => run.runId === ctx.runId)
      ? value.runs
      : [...(value.runs ?? []), { runId: ctx.runId, actorId: ctx.actorId, parentId: ctx.initialChild?.work?.parentId ?? null, attempt: ctx.actorAttempt, startedAt: Date.now(), status: 'running' }],
    agent: { ...value.agent!, inputs: captureInputs(value, ctx.resources.projectSnapshot(ctx.task.projectId), ctx.allowedInputs) },
  }))
}

const applyLoadedInputs = async (ctx: PiBrokerContext, inputs: LoadInputs): Promise<void> => {
  if (inputs.inputIds.length) {
    for (const id of inputs.inputIds) if (!ctx.allowedInputs.includes(id)) ctx.allowedInputs.push(id)
    await saveBrokerState(ctx, (value) => ({
      ...value,
      agent: {
        ...value.agent,
        inputIds: [...ctx.allowedInputs],
        inputs: captureInputs(value, ctx.resources.projectSnapshot(ctx.task.projectId), ctx.allowedInputs),
      },
    }))
  }
  if (inputs.contextChanged)
    await saveBrokerState(ctx, (value) => ({
      ...value,
      agent: { ...value.agent, context: brokerSegments(ctx, inputs.context), checkpointMessages: value.messages.length, contextVersion: value.agent.contextVersion + 1 },
    }))
}

const buildActorLoadReply = (ctx: PiBrokerContext, saved: PiActorState, agent: PiActorState['agent'], inputs: LoadInputs, current: Awaited<ReturnType<typeof brokerCapabilities>>): PiResponse => {
  const files = ctx.resources
    .projectSnapshot(ctx.task.projectId)!
    .files.filter((row): boolean => row.readable && !row.mediaType && ctx.allowedInputs.includes(row.id))
    .map(({ id, name }) => ({ id, name }))
  const cwd = brokerPermissions(ctx).file ? ctx.resources.workspace?.cwd(ctx.task.projectId, ctx.task.taskId, ctx.sessionId) : undefined
  const team = teamIdentity(ctx.resources, brokerRootState(ctx), ctx.childId)
  return reply(
    JSON.stringify({
      context: inputs.context,
      entryMode: inputs.entryMode,
      ...(inputs.promptMessages ? { promptMessages: inputs.promptMessages } : {}),
      prompt: saved.browser?.status === 'active' ? `${inputs.prompt}\nbrowser_resumed: observe current page; discard every previous plan.` : inputs.prompt,
      files,
      ...(cwd ? { cwd } : {}),
      ...(agent.mode === 'real' && ctx.resources.models
        ? {
            model: ctx.resources.models.resolve(agent.model).model,
            ...(agent.model?.reasoningEffort ? { reasoningEffort: agent.model.reasoningEffort } : {}),
          }
        : {}),
      role: ctx.initialChild?.work?.role ?? 'main',
      ...(team ? { team } : {}),
      ...(ctx.initialChild?.work?.activation?.outputSchema ? { outputSchema: ctx.initialChild.work.activation.outputSchema } : {}),
      ...(ctx.initialChild?.work?.activation ? { activationId: ctx.initialChild.work.activation.id } : {}),
      sessionId: agent.sessionId,
      turnId: ctx.turnId,
      capabilities: todoCapabilities(webCapabilities(activeCapabilities(current, ctx.registry, ctx.skills), ctx.resources.web), ctx.allowParallelInProgress),
      requestPrefix: createHash('sha256').update(`${ctx.task.taskId}/${ctx.task.version}/${ctx.actorId}/${ctx.actorAttempt}/${agent.sessionId}/${agent.contextVersion}`).digest('hex'),
    } satisfies PiLoad),
  )
}

/** Reconcile durable actor state and return the complete fresh Runtime load payload. */
export const loadBrokerActor = async (ctx: PiBrokerContext): Promise<PiResponse> => {
  await prepareBroker(ctx)
  await brokerGate(ctx)
  if (!ctx.childId) ctx.activations.attach(brokerRootState(ctx))
  const current = await brokerCapabilities(ctx)
  await saveActorLoad(ctx)
  const saved = brokerState(ctx)
  const agent = saved.agent!
  const inputs = await ctx.requests!.prepareLoadInputs()
  await applyLoadedInputs(ctx, inputs)
  return buildActorLoadReply(ctx, saved, agent, inputs, current)
}
