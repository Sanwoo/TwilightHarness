/** Broker Step preparation, capability declarations, message commits and tool intent admission. */
import { defaultPtcSettings, ptcToolParameters } from '@workspace/shared/capabilities'
import { canonicalJson } from '@workspace/shared/common'
import { questionParameters, teamToolSchemas } from '@workspace/shared/tasks'
import { goalHost } from '../../automation/goals/goal-host.ts'
import { teamIdentity } from '../../sessions/agent-team.ts'
import { webCapabilities } from '../../capabilities/web/web-tools.ts'
import { preparePlanStep } from '../control/plan-mode.ts'
import type { PiOperation, PiReply, PiResponse } from '../runtime/runtime-protocol.ts'
import { toolReply as reply } from '../tools/pi-content-tools.ts'
import { todoCapabilities, todoDescription } from '../tools/todo-tool.ts'
import { activateStepCapabilities, activeCapabilities, refreshCapabilityCatalog } from './pi-capabilities.ts'
import type { PiActorState } from './pi-actor.ts'
import { brokerBlocked, brokerCapabilities, brokerGate, brokerPermissions } from './pi-broker-authority.ts'
import type { PiBrokerContext } from './pi-broker-contract.ts'
import { brokerEndTurn, brokerRequestLifecycleContext, brokerRootState, recordBrokerEvent, saveBrokerState } from './pi-broker-core.ts'
import { parsePiTranscript } from './pi-recovery.ts'

/** Freeze tool admission and mode together before each Step, never during a tool batch or retry. */
export const prepareStepCapabilities = async (ctx: PiBrokerContext, commitPlan = false): Promise<PiReply> => {
  const observation = await ctx.skills.observe?.(ctx.signal)
  const pinned = await brokerCapabilities(ctx)
  const current = refreshCapabilityCatalog(pinned, ctx.role, ctx.skills, ctx.registry, observation)
  const plan = await preparePlanStep(ctx.resources, ctx.task.taskId, !!ctx.childId, commitPlan, ctx.signal)
  const access = brokerPermissions(ctx)
  const next = activateStepCapabilities(current, ctx.role, access.file, access.browser, ctx.registry, !!ctx.initialChild?.work?.subagent, plan?.entered ?? false)
  if (canonicalJson(pinned) !== canonicalJson(next))
    await saveBrokerState(ctx, (value): PiActorState => ({
      ...value,
      agent: {
        ...value.agent!,
        capabilities: next,
        // Earlier Steps retain their original pins; current validation follows exact Host-owned replacements.
        ...(value.agent!.inputs ? { inputs: { ...value.agent!.inputs, tools: value.agent!.inputs.tools.filter((pin) => !ctx.registry.isWithdrawn(pin) || !ctx.registry.get(pin.name)) } } : {}),
      },
    }))
  const available = webCapabilities(activeCapabilities(next, ctx.registry, ctx.skills), ctx.resources.web)
  const member = teamIdentity(ctx.resources, brokerRootState(ctx), ctx.childId)
  const visible = {
    ...available,
    tools: available.tools.filter((tool) => member || !(tool.name in teamToolSchemas)),
    enabled: available.enabled.filter((name) => member || !(name in teamToolSchemas)),
  }
  const stepTools = ctx.tools!.pinStepTools(visible.enabled)
  return {
    ...reply(JSON.stringify(todoCapabilities(visible, ctx.allowParallelInProgress))),
    planActive: plan?.active ?? false,
    declarations: stepTools.map((tool) => ({
      name: tool.name,
      description: tool.name === 'todo_write' ? todoDescription(ctx.allowParallelInProgress) : tool.description,
      parameters: Object.fromEntries(
        Object.entries(
          tool.name === 'ask_user_question'
            ? questionParameters(ctx.questionConfig)
            : tool.name === 'run_code'
              ? ptcToolParameters(ctx.resources.executionSettings().settings.ptc ?? defaultPtcSettings())
              : tool.parameters,
        ),
      ),
    })),
  }
}

/** Validate a Step start, freeze capabilities and advance goal admission. */
export const startBrokerStep = async (ctx: PiBrokerContext, operation: Extract<PiOperation, { kind: 'step' }>): Promise<PiResponse> => {
  await brokerGate(ctx)
  await ctx.lifecycle.stage('modelSelection', { ...brokerRequestLifecycleContext(ctx), stepId: operation.stepId, model: operation.model })
  await brokerGate(ctx)
  const prepared = await prepareStepCapabilities(ctx, true)
  if (!ctx.childId && !(await goalHost(ctx.resources.conversations).admit(brokerRootState(ctx), operation.stepId, ctx.signal))) {
    await saveBrokerState(ctx, (saved) => ({ ...saved, phase: 'cancelled', agent: { ...saved.agent, notice: '目标续轮已失效，未调用模型。' } }))
    await brokerEndTurn(ctx, 'cancelled')
    return reply('Goal reservation rejected', true, true)
  }
  await recordBrokerEvent(ctx, { type: 'step/start', stepId: operation.stepId })
  await recordBrokerEvent(ctx, { type: 'model/selected', stepId: operation.stepId, model: operation.model })
  return prepared
}

/** Return capability declarations or a blocked admission reply. */
export const loadBrokerCapabilities = async (ctx: PiBrokerContext): Promise<PiResponse> => {
  try {
    await brokerGate(ctx)
  } catch {
    return await brokerBlocked(ctx)
  }
  return await prepareStepCapabilities(ctx)
}

/** Parse and commit one Runtime message, updating the assistant draft only after acceptance. */
export const commitBrokerMessage = async (ctx: PiBrokerContext, operation: Extract<PiOperation, { kind: 'message' }>): Promise<PiResponse> => {
  if (operation.requestId && Buffer.byteLength(operation.text) > 16000000) {
    await ctx.requests!.rejectOutput(operation.requestId)
    await brokerEndTurn(ctx, 'length')
    throw new Error('Model output limit exceeded')
  }
  const message = parsePiTranscript(`[${operation.text}]`)[0]!
  await ctx.tools!.beforeMessage(message)
  const committed = await ctx.requests!.commitMessage(operation, message)
  if (committed && message.role === 'assistant') await ctx.tools!.acceptAssistant(message)
  return { ...reply('Saved'), committed }
}

/** Gate tool intent admission and return the current enabled capability set. */
export const admitBrokerIntent = async (ctx: PiBrokerContext, operation: Extract<PiOperation, { kind: 'intent' }>): Promise<PiResponse> => {
  try {
    await brokerGate(ctx)
  } catch {
    return await brokerBlocked(ctx)
  }
  const requestCapabilities = webCapabilities(await brokerCapabilities(ctx), ctx.resources.web)
  return await ctx.tools!.admitIntent(operation, requestCapabilities.enabled)
}
