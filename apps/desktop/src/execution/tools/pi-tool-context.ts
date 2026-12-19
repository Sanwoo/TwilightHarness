import type { BrowserSession } from '../../capabilities/browser/browser-session.ts'
import { type ToolContext, type ToolDefinition, type ToolRegistry } from './tool-registry.ts'
import type { RequestLifecycleContext } from '../agent/pi-lifecycle.ts'
import { executeBuiltinTool, type BuiltinContext, type BuiltinEffects } from './pi-builtin-execution.ts'
import { bindToolAttachments, bindToolInputs, type createToolResources } from './tool-resources.ts'
import { operationApprovals } from '../approvals/operation-approvals.ts'
import { piModelRoute } from '../models/pi-model.ts'
import {
  createBrowserBinding,
  createExitPlanBinding,
  createNativeBinding,
  createOptionalToolBindings,
  createPluginBinding,
  createPresentBinding,
  type ToolBindingContext,
} from './pi-tool-context-bindings.ts'
import type { Call, PreparedTool } from './pi-tool-execution.ts'

/** Options used to bind one admitted call's tool context. */
export interface ToolContextOptions {
  builtin: BuiltinContext
  sessionId: string
  turnId: string
  call: Call
  intent: PreparedTool['intent']
  tool?: ToolDefinition | undefined
  effects: BuiltinEffects
  scope: symbol
  registry: ToolRegistry
  stepTools?: ReadonlyMap<string, ToolDefinition> | undefined
  attachments: ReturnType<typeof createToolResources>
  browser: { current?: BrowserSession | undefined }
  browserFactory?: ((signal: AbortSignal) => Promise<BrowserSession>) | undefined
  permits: (name: string) => boolean
  lifecycleContext: () => RequestLifecycleContext
  invoke: ToolContext['invoke']
}
/** Bind only capabilities for this admitted call; invocation stays in the broker's existing queue. */
export const bindPiToolContext = (options: ToolContextOptions): ToolContext => {
  const { call, intent, effects, attachments, invoke, sessionId, turnId, scope } = options
  const { resources, task, state, permissions, allowedInputs, allowParallelInProgress, childId } = options.builtin
  const signal = options.builtin.signal
  const pluginPolicy = operationApprovals(resources).policy(task.taskId, sessionId)
  const execution = { projectId: task.projectId, taskId: task.taskId, sessionId, signal, authorized: () => permissions().file }
  const jobSource = {
    projectId: task.projectId,
    conversationId: resources.conversations.find(task.taskId)?.id ?? task.conversation?.id ?? task.taskId,
    taskId: task.taskId,
    taskVersion: task.version,
    toolId: call.id,
    ...(childId ? { childId } : {}),
  }
  const binding: ToolBindingContext = { options, pluginPolicy, execution, jobSource }
  const context: ToolContext = {
    permissionPreset: pluginPolicy?.preset,
    callId: call.id,
    rootCallId: call.rootCallId ?? call.id,
    sessionId,
    stepId: state().agent.execution?.stepId ?? turnId,
    projectId: task.projectId,
    signal,
    todo: { allowParallelInProgress },
    web: resources.web,
    ...createNativeBinding(binding, () => context),
    browser: createBrowserBinding(binding, () => context),
    ...createPluginBinding(binding, () => context),
    ...createExitPlanBinding(binding),
    present: createPresentBinding(binding),
    ...createOptionalToolBindings(binding),
    attachments: bindToolAttachments(resources, task.projectId, {
      ...execution,
      model: () => (state().agent.mode === 'fake' ? piModelRoute : resources.models?.resolve(state().agent.model).model),
      handle: (ref) => attachments.issue(scope, ref),
    }),
    inputs: bindToolInputs(resources, task.projectId, { ...execution, allowed: allowedInputs, used: (ids) => effects.sources.push(...ids) }),
    builtin: (name, args) => {
      if (name !== call.name) throw new Error('Builtin adapters cannot dispatch another tool; use invoke')
      return executeBuiltinTool(name, args, intent.id, options.builtin, effects)
    },
    invoke,
  }
  return context
}
