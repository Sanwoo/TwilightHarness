import { bindBrowserTool } from '../../capabilities/browser/browser-tools.ts'
import { bindNativeTool } from '../../capabilities/native/native-tools.ts'
import { bindWorkflowTool } from '../../automation/workflows/workflow-host.ts'

import { bindPluginManagement } from '../../extensions/plugins/plugin-tools.ts'

import { canonicalJson } from '@workspace/shared/common'
import { shellToolSchemas } from '@workspace/shared/capabilities'
import { workspaceToolSchemas } from '@workspace/shared/resources'
import { worktreeToolSchemas } from '@workspace/shared/sessions'
import { bindWorktree } from '../../capabilities/worktrees/worktree-tools.ts'

import { reviewPlan } from '../control/plan-mode.ts'
import { piModelRoute } from '../models/pi-model.ts'

import { operationApprovals } from '../approvals/operation-approvals.ts'

import { toolReply as reply } from './pi-content-tools.ts'

import type { BrowserSession } from '../../capabilities/browser/browser-session.ts'

import { ToolExecutionError, type ToolContext, type ToolDefinition, type ToolRegistry } from './tool-registry.ts'

import type { RequestLifecycleContext } from '../agent/pi-lifecycle.ts'
import { executeBuiltinTool, type BuiltinContext, type BuiltinEffects } from './pi-builtin-execution.ts'
import { bindToolAttachments, bindToolInputs, createToolResources } from './tool-resources.ts'

import { bindJobTools } from '../../automation/jobs/job-tools.ts'

import type { Call, PreparedTool } from './pi-tool-execution.ts'
interface ToolContextOptions {
  builtin: BuiltinContext
  sessionId: string
  turnId: string
  call: Call
  intent: PreparedTool['intent']
  tool?: ToolDefinition
  effects: BuiltinEffects
  scope: symbol
  registry: ToolRegistry
  stepTools?: ReadonlyMap<string, ToolDefinition>
  attachments: ReturnType<typeof createToolResources>
  browser: { current?: BrowserSession }
  browserFactory?: (signal: AbortSignal) => Promise<BrowserSession>
  permits: (name: string) => boolean
  lifecycleContext: () => RequestLifecycleContext
  invoke: ToolContext['invoke']
}
/** Bind only capabilities for this admitted call; invocation stays in the broker's existing queue. */
export const bindPiToolContext = (options: ToolContextOptions): ToolContext => {
  const { builtin, sessionId, turnId, call, intent, tool, effects, scope, registry, stepTools, attachments, browser, browserFactory, permits, lifecycleContext, invoke } = options
  const { resources, task, state, rootState, gate, permissions, allowedInputs, allowParallelInProgress, actorId, actorAttempt, childId, signal: callSignal } = builtin
  const pluginPolicy = operationApprovals(resources).policy(task.taskId, sessionId)
  const execution = { projectId: task.projectId, taskId: task.taskId, sessionId, signal: callSignal, authorized: () => permissions().file }
  const jobSource = {
    projectId: task.projectId,
    conversationId: resources.conversations.find(task.taskId)?.id ?? task.conversation?.id ?? task.taskId,
    taskId: task.taskId,
    taskVersion: task.version,
    toolId: call.id,
    ...(childId ? { childId } : {}),
  }
  const context: ToolContext = {
    permissionPreset: pluginPolicy?.preset,
    callId: call.id,
    rootCallId: call.rootCallId ?? call.id,
    sessionId,
    stepId: state().agent.execution?.stepId ?? turnId,
    projectId: task.projectId,
    signal: callSignal,
    todo: { allowParallelInProgress },
    web: resources.web,
    ...(call.name === 'native' && resources.native
      ? {
          native: bindNativeTool(resources.native, {
            sessionId,
            signal: callSignal,
            admit: gate,
            current: () => registry.get(call.name) === tool,
            policyCurrent: () => operationApprovals(resources).policy(task.taskId, sessionId)?.id === pluginPolicy?.id,
            saveImages: (images) => context.attachments.saveImages!(images),
          }),
        }
      : {}),
    browser: bindBrowserTool({
      signal: callSignal,
      open: async () => {
        if (!browserFactory || !permissions().browser) throw new ToolExecutionError('BROWSER_UNAVAILABLE', 'Browser access unavailable')
        browser.current = await browserFactory(callSignal)
        return browser.current
      },
      guard: async () => {
        await gate()
        if (!permissions().browser || registry.get(call.name) !== tool) throw new ToolExecutionError('BROWSER_AUTHORITY_CHANGED', 'Browser authority changed')
        const currentPolicy = operationApprovals(resources).policy(task.taskId, sessionId)
        if (currentPolicy?.id !== pluginPolicy?.id) throw new ToolExecutionError('APPROVAL_REJECTED', 'Browser approval policy changed')
      },
      saveImages: (images) => context.attachments.saveImages!(images),
      upload: (fileId) => {
        callSignal.throwIfAborted()
        if (!permissions().file || !allowedInputs.includes(fileId) || !resources.readBrowserUpload)
          throw new ToolExecutionError('FS_ACCESS_DENIED', 'Upload requires an authorized input file reference')
        const file = resources.readBrowserUpload(task.projectId, fileId)
        effects.sources.push(fileId)
        return file
      },
      observed: (value) => {
        if (value.status === 'human_required') effects.output = reply(JSON.stringify(value), true)
      },
    }),
    ...(call.name === 'plugin_manager' && resources.plugins
      ? {
          plugins: bindPluginManagement(resources.plugins, {
            operationId: intent.id,
            unrestricted: pluginPolicy?.preset === 'danger-full-access',
            signal: callSignal,
            authorize: async () => {
              await gate()
              const policy = operationApprovals(resources).policy(task.taskId, sessionId)
              return policy?.id === pluginPolicy?.id && !!policy && (policy.preset === 'danger-full-access' || policy.policy === 'ask') && permits(call.name) && registry.get(call.name) === tool
            },
            approve: async (args, request, signal) =>
              (await operationApprovals(resources).request({
                task: rootState(),
                sessionId,
                actorId,
                attempt: actorAttempt,
                turnId,
                stepId: context.stepId,
                callId: call.id,
                toolId: intent.id,
                toolName: call.name,
                args,
                request,
                signal,
              })) === 'allowed-once',
          }),
        }
      : {}),
    ...(!childId
      ? {
          exitPlanMode: (plan: string) =>
            reviewPlan(
              resources,
              rootState(),
              call.id,
              plan,
              callSignal,
              async () => {
                await gate()
                if (registry.get('exit_plan_mode') !== tool || !resources.taskControl?.confirmed())
                  throw new ToolExecutionError('PLAN_REVIEW_EXPIRED', 'The review instance is no longer available; present the plan again.')
              },
              () => {
                effects.concludeTurn = true
              },
            ),
        }
      : {}),
    present: (files) => {
      callSignal.throwIfAborted()
      const execution = state().agent.execution
      if (!execution || execution.turnId !== turnId || execution.outcome || execution.status !== 'running') throw new ToolExecutionError('PRESENT_TURN_CLOSED', 'present requires an open turn')
      if (!resources.workspace || !permissions().file) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Session file access unavailable')
      return { turnId, files: files.map((file) => ({ ...file, path: resources.workspace!.file(task.projectId, task.taskId, sessionId, file.path).path })) }
    },
    ...(call.name === 'workflow' && resources.workflow ? { workflow: bindWorkflowTool(resources.workflow, { taskId: task.taskId, id: actorId, sessionId }, jobSource, callSignal) } : {}),
    ...(resources.jobs ? { jobs: bindJobTools(resources, task, sessionId, callSignal, childId) } : {}),
    ...(call.name === 'run_code' && resources.ptc
      ? {
          ptc: resources.ptc.bind({
            ...execution,
            authority: () => canonicalJson({ policy: operationApprovals(resources).policy(task.taskId, sessionId) ?? null, permissions: permissions() }),
            tools: [...(stepTools?.keys() ?? [])],
          }),
        }
      : {}),
    ...(call.name in shellToolSchemas && resources.processes
      ? {
          process: resources.processes.bind({
            ...execution,
            toolId: intent.id,
            jobSource,
          }),
        }
      : {}),
    ...(call.name in workspaceToolSchemas && resources.workspace
      ? {
          workspace: resources.workspace.bind({
            ...execution,
            nested: !!call.parentCallId,
            model: () => (state().agent.mode === 'fake' ? piModelRoute : lifecycleContext().model),
          }),
        }
      : {}),
    ...(call.name in worktreeToolSchemas && resources.worktrees && !childId ? { worktree: bindWorktree(resources.worktrees, task.taskId, callSignal) } : {}),
    attachments: bindToolAttachments(resources, task.projectId, {
      ...execution,
      model: () => (state().agent.mode === 'fake' ? piModelRoute : resources.models?.resolve(state().agent.model).model),
      handle: (ref) => attachments.issue(scope, ref),
    }),
    inputs: bindToolInputs(resources, task.projectId, { ...execution, allowed: allowedInputs, used: (ids) => effects.sources.push(...ids) }),
    builtin: (name, args) => {
      if (name !== call.name) throw new Error('Builtin adapters cannot dispatch another tool; use invoke')
      return executeBuiltinTool(name, args, intent.id, builtin, effects)
    },
    invoke,
  }
  return context
}
