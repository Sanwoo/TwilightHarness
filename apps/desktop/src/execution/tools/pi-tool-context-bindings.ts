/**
 * Module: execution/tools/pi-tool-context-bindings
 * Responsibility: per-call capability bindings for native, browser, plugin, plan, present and external tools.
 * Boundary: bind only capabilities for this admitted call; invocation stays in the broker's existing queue.
 */
import { canonicalJson } from '@workspace/shared/common'
import { shellToolSchemas } from '@workspace/shared/capabilities'
import { workspaceToolSchemas } from '@workspace/shared/resources'
import { worktreeToolSchemas } from '@workspace/shared/sessions'
import type { ApprovalPolicyFact } from '@workspace/shared/tasks'
import { bindBrowserTool } from '../../capabilities/browser/browser-tools.ts'
import { bindNativeTool } from '../../capabilities/native/native-tools.ts'
import { bindWorktree } from '../../capabilities/worktrees/worktree-tools.ts'
import { bindWorkflowTool } from '../../automation/workflows/workflow-host.ts'
import { bindPluginManagement } from '../../extensions/plugins/plugin-tools.ts'
import { bindJobTools } from '../../automation/jobs/job-tools.ts'
import { reviewPlan } from '../control/plan-mode.ts'
import { piModelRoute } from '../models/pi-model.ts'
import { operationApprovals } from '../approvals/operation-approvals.ts'
import { toolReply as reply } from './pi-content-tools.ts'
import { ToolExecutionError, type ToolContext } from './tool-registry.ts'
import type { ToolContextOptions } from './pi-tool-context.ts'

interface ToolExecutionBinding {
  projectId: string
  taskId: string
  sessionId: string
  signal: AbortSignal
  authorized: () => boolean
}

interface JobSourceBinding {
  projectId: string
  conversationId: string
  taskId: string
  taskVersion: number
  toolId: string
  childId?: string
}

/** Shared per-call references needed by optional capability binding builders. */
export interface ToolBindingContext {
  options: ToolContextOptions
  pluginPolicy: ApprovalPolicyFact | undefined
  execution: ToolExecutionBinding
  jobSource: JobSourceBinding
}

/** Bind the optional native adapter for an admitted native call. */
export const createNativeBinding = (binding: ToolBindingContext, getContext: () => ToolContext): Partial<ToolContext> => {
  const { options, pluginPolicy } = binding
  const { resources, task, signal, gate } = options.builtin
  const { call, tool, sessionId, registry } = options
  if (call.name !== 'native' || !resources.native) return {}
  return {
    native: bindNativeTool(resources.native, {
      sessionId,
      signal,
      admit: gate,
      current: () => registry.get(call.name) === tool,
      policyCurrent: () => operationApprovals(resources).policy(task.taskId, sessionId)?.id === pluginPolicy?.id,
      saveImages: (images) => getContext().attachments.saveImages!(images),
    }),
  }
}

/** Bind browser authority, upload and observation callbacks for the admitted call. */
export const createBrowserBinding = (binding: ToolBindingContext, getContext: () => ToolContext): ToolContext['browser'] => {
  const { options, pluginPolicy } = binding
  const { resources, task, signal, gate, permissions, allowedInputs } = options.builtin
  const { call, tool, effects, browser, browserFactory, sessionId, registry } = options
  return bindBrowserTool({
    signal,
    open: async () => {
      if (!browserFactory || !permissions().browser) throw new ToolExecutionError('BROWSER_UNAVAILABLE', 'Browser access unavailable')
      browser.current = await browserFactory(signal)
      return browser.current
    },
    guard: async () => {
      await gate()
      if (!permissions().browser || registry.get(call.name) !== tool) throw new ToolExecutionError('BROWSER_AUTHORITY_CHANGED', 'Browser authority changed')
      const currentPolicy = operationApprovals(resources).policy(task.taskId, sessionId)
      if (currentPolicy?.id !== pluginPolicy?.id) throw new ToolExecutionError('APPROVAL_REJECTED', 'Browser approval policy changed')
    },
    saveImages: (images) => getContext().attachments.saveImages!(images),
    upload: (fileId) => {
      signal.throwIfAborted()
      if (!permissions().file || !allowedInputs.includes(fileId) || !resources.readBrowserUpload) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Upload requires an authorized input file reference')
      const file = resources.readBrowserUpload(task.projectId, fileId)
      effects.sources.push(fileId)
      return file
    },
    observed: (value) => {
      if (value.status === 'human_required') effects.output = reply(JSON.stringify(value), true)
    },
  })
}

/** Bind plugin management authorization and main-owned approval callbacks. */
export const createPluginBinding = (binding: ToolBindingContext, getContext: () => ToolContext): Partial<ToolContext> => {
  const { options, pluginPolicy } = binding
  const { resources, task, signal, gate, rootState, actorId, actorAttempt } = options.builtin
  const { call, intent, tool, registry, permits, sessionId, turnId } = options
  if (call.name !== 'plugin_manager' || !resources.plugins) return {}
  return {
    plugins: bindPluginManagement(resources.plugins, {
      operationId: intent.id,
      unrestricted: pluginPolicy?.preset === 'danger-full-access',
      signal,
      authorize: async () => {
        await gate()
        const policy = operationApprovals(resources).policy(task.taskId, sessionId)
        return policy?.id === pluginPolicy?.id && !!policy && (policy.preset === 'danger-full-access' || policy.policy === 'ask') && permits(call.name) && registry.get(call.name) === tool
      },
      approve: async (args, request, approvalSignal) =>
        (await operationApprovals(resources).request({
          task: rootState(),
          sessionId,
          actorId,
          attempt: actorAttempt,
          turnId,
          stepId: getContext().stepId,
          callId: call.id,
          toolId: intent.id,
          toolName: call.name,
          args,
          request,
          signal: approvalSignal,
        })) === 'allowed-once',
    }),
  }
}

/** Bind plan review for non-delegated callers with live tool confirmation checks. */
export const createExitPlanBinding = (binding: ToolBindingContext): Partial<ToolContext> => {
  const { options } = binding
  const { resources, signal, gate, childId, rootState } = options.builtin
  const { call, tool, registry, effects } = options
  if (childId) return {}
  return {
    exitPlanMode: (plan: string) =>
      reviewPlan(
        resources,
        rootState(),
        call.id,
        plan,
        signal,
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
}

/** Bind turn-scoped present projection for authorized session files. */
export const createPresentBinding = (binding: ToolBindingContext): NonNullable<ToolContext['present']> => {
  const { resources, task, state, signal, permissions } = binding.options.builtin
  const { sessionId, turnId } = binding.options
  return (files) => {
    signal.throwIfAborted()
    const execution = state().agent.execution
    if (!execution || execution.turnId !== turnId || execution.outcome || execution.status !== 'running') throw new ToolExecutionError('PRESENT_TURN_CLOSED', 'present requires an open turn')
    if (!resources.workspace || !permissions().file) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Session file access unavailable')
    return { turnId, files: files.map((file) => ({ ...file, path: resources.workspace!.file(task.projectId, task.taskId, sessionId, file.path).path })) }
  }
}

/** Bind optional workflow, jobs, PTC, process, workspace and worktree services for the admitted call. */
export const createOptionalToolBindings = (binding: ToolBindingContext): Partial<ToolContext> => {
  const { options, execution, jobSource } = binding
  const { resources, task, state, signal, permissions, childId, actorId } = options.builtin
  const { call, intent, stepTools, lifecycleContext } = options
  return {
    ...(call.name === 'workflow' && resources.workflow
      ? { workflow: bindWorkflowTool(resources.workflow, { taskId: task.taskId, id: actorId, sessionId: execution.sessionId }, jobSource, signal) }
      : {}),
    ...(resources.jobs ? { jobs: bindJobTools(resources, task, execution.sessionId, signal, childId) } : {}),
    ...(call.name === 'run_code' && resources.ptc
      ? {
          ptc: resources.ptc.bind({
            ...execution,
            authority: () => canonicalJson({ policy: operationApprovals(resources).policy(task.taskId, execution.sessionId) ?? null, permissions: permissions() }),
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
    ...(call.name in worktreeToolSchemas && resources.worktrees && !childId ? { worktree: bindWorktree(resources.worktrees, task.taskId, signal) } : {}),
  }
}
