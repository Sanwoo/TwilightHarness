/**
 * Module: app/profile-controller-services
 * Responsibility: profile-owned service creation/teardown declarations and quiesce ordering.
 * Boundary: operates on the controller context and profile resources; services own their own internals.
 */
import { resolvePtcSettings } from '@workspace/shared/capabilities'
import type { TaskState } from '@workspace/shared/tasks'
import { createTaskController, type TurnControl } from '../execution/control/task-controller.ts'
import { runPiScheduler } from '../execution/agent/pi-scheduler.ts'
import { createJobs } from '../automation/jobs/job-host.ts'
import { createMcpService } from '../capabilities/mcp/mcp-service.ts'
import { createProcessTools } from '../platform/process/process-tools.ts'
import { createPtcHost } from '../execution/ptc/ptc-host.ts'
import { createSchedules } from '../automation/schedules/schedule-host.ts'
import { createWorkflowHost } from '../automation/workflows/workflow-host.ts'
import { createWorktrees } from '../capabilities/worktrees/worktree-service.ts'
import { createForge } from '../capabilities/forge/forge-service.ts'
import type { ProfileControllerContext, ProfileControllerOptions, ProfileServiceDefinition, ProfileServiceMode, ProfileServiceTable } from './profile-controller-types.ts'
import type { ProfileResources } from './profile-resources.ts'
import { cancelProfileConfirmation } from './profile-confirmation.ts'
import { cancelProfileApprovals } from './profile-resources-storage.ts'
import type { ProfileStateMachine } from '../profile/profile-state-machine.ts'

/** Controller dependencies needed to construct and stop profile services. */
export interface ProfileServiceContext {
  options: ProfileControllerOptions
  profileState: ProfileStateMachine
  stopped: Set<string>
  verify: () => Promise<void>
}

const createTaskExecutor =
  (context: ProfileServiceContext, resources: ProfileResources): ((task: TaskState, signal: AbortSignal, admit: () => Promise<void>, turn: TurnControl) => Promise<void>) =>
  async (task, signal, admit, turn): Promise<void> => {
    if (!context.options.runPi || !task.agent) throw new Error('Pi Runtime unavailable')
    await runPiScheduler({
      resources,
      task,
      signal,
      turnSignal: turn.signal,
      onTurnIdle: turn.onIdle,
      admit,
      runPi: context.options.runPi,
      ...(context.options.releasePiAgent !== undefined ? { releasePiAgent: context.options.releasePiAgent } : {}),
      ...(context.options.closeSessionBrowser ? { closeBrowser: (task, childId) => context.options.closeSessionBrowser!(resources, task, childId) } : {}),
      ...(context.options.browser ? { browser: (task, childId, signal) => context.options.browser!(resources, task, childId, context.verify, signal) } : {}),
    })
  }

const createTaskControlService = (context: ProfileServiceContext): ProfileServiceDefinition => ({
  create: (resources): void => {
    if (context.stopped.has('task-close')) resources.taskControl = undefined
    resources.taskControl ??= createTaskController({
      resources,
      deviceId: context.options.identity.deviceId,
      verify: context.verify,
      allowFakeModel: context.options.allowFakeModel,
      /** Start only from a persisted host-owned command wake; Zustand subscriptions never execute tools. */
      agentExecutor: createTaskExecutor(context, resources),
    })
    context.stopped.delete('task-close')
    context.profileState.send({ type: 'task-close-started', started: false })
  },
  stop: (resources, mode): Promise<void> | undefined => {
    if (mode === 'recover') return resources.taskControl?.disconnect('recover')
    context.profileState.send({ type: 'task-close-started', started: !!resources.taskControl })
    return resources.taskControl?.close()
  },
})

const createJobsService = (context: ProfileServiceContext): ProfileServiceDefinition => ({
  create: (resources): void => {
    resources.jobs = createJobs(resources)
    context.stopped.delete('jobs')
  },
  stop: (resources): Promise<void> | undefined => resources.jobs?.close(),
})

const createMcpServiceDefinition = (context: ProfileServiceContext): ProfileServiceDefinition => ({
  create: (resources): void => {
    resources.mcp = createMcpService(resources.mcpSettings, context.options.processHost!, resources.registry, resources.mcpCatalog)
    context.stopped.delete('mcp')
  },
  stop: (resources): Promise<void> | undefined => resources.mcp?.close(),
})

const createProcessesService = (context: ProfileServiceContext): ProfileServiceDefinition => ({
  create: (resources): void => {
    resources.processes = createProcessTools(context.options.processHost!, resources.workspace, resources.jobs)
  },
})

const createWorkflowService = (context: ProfileServiceContext): ProfileServiceDefinition => ({
  create: (resources): void => {
    resources.workflow = createWorkflowHost(resources, context.options.processHost!)
  },
})

const createPtcService = (context: ProfileServiceContext): ProfileServiceDefinition => ({
  create: (resources): void => {
    resources.ptc = createPtcHost(context.options.processHost!, resources.workspace, () => resolvePtcSettings(resources.executionSettings().settings.ptc))
    context.stopped.delete('ptc')
  },
  stop: (resources): Promise<void> | undefined => resources.ptc?.close(),
})

const createWorktreesService = (context: ProfileServiceContext): ProfileServiceDefinition => ({
  create: (resources): void => {
    resources.worktrees = createWorktrees(resources, context.options.processHost!)
  },
})

const createForgeService = (context: ProfileServiceContext): ProfileServiceDefinition => ({
  create: (resources): void => {
    resources.forge = createForge(resources, context.options.processHost!)
    context.stopped.delete('forge')
  },
  stop: (resources): Promise<void> | undefined => resources.forge?.close(),
})

const createSchedulesService = (context: ProfileServiceContext): ProfileServiceDefinition => ({
  create: (resources): void => {
    resources.processHost = context.options.processHost
    resources.schedules = createSchedules(resources, { allowFakeModel: context.options.allowFakeModel, ...(context.options.processHost ? { processHost: context.options.processHost } : {}) })
    context.stopped.delete('schedules')
  },
  stop: (resources): Promise<void> | undefined => resources.schedules?.dispose(),
})

const createAutomationApiService = (context: ProfileServiceContext): ProfileServiceDefinition => ({
  create: (resources): Promise<void> => {
    context.stopped.delete('automationApi')
    return resources.automationApi.resume()
  },
  stop: (resources): Promise<void> => resources.automationApi.suspend(),
})

/** Profile-owned service creation and teardown are declared together in this lifecycle table. */
export const createProfileServices = (context: ProfileServiceContext): ProfileServiceTable => ({
  taskControl: createTaskControlService(context),
  jobs: createJobsService(context),
  mcp: createMcpServiceDefinition(context),
  processes: createProcessesService(context),
  workflow: createWorkflowService(context),
  ptc: createPtcService(context),
  worktrees: createWorktreesService(context),
  forge: createForgeService(context),
  automationApi: createAutomationApiService(context),
  schedules: createSchedulesService(context),
})

const stopService = (services: ProfileServiceTable, name: keyof ProfileServiceTable, resources: ProfileResources, mode: ProfileServiceMode): Promise<void> | undefined => {
  const definition: ProfileServiceDefinition = services[name]
  return definition.stop?.(resources, mode)
}

/** Stop profile-owned services in dependency order, skipping stages already completed for this scope. */
export const quiesceProfile = async (context: ProfileControllerContext, services: ProfileServiceTable, mode: ProfileServiceMode): Promise<void> => {
  const current = context.current
  if (!current) return
  const { resources, storage } = current
  if (!context.stopped.has('schedules')) resources.schedules?.suspend()
  const stages: [string, () => Promise<void> | undefined][] = [
    ['forge', () => stopService(services, 'forge', resources, mode)],
    ['automationApi', () => stopService(services, 'automationApi', resources, mode)],
    ['schedules', () => stopService(services, 'schedules', resources, mode)],
    ['approvals', () => (storage.writable() ? cancelProfileApprovals(resources, context.options.allowFakeModel === true, 'cancelled') : undefined)],
    [
      'confirmation',
      () => {
        cancelProfileConfirmation(resources, mode === 'close')
        return undefined
      },
    ],
    ['jobs', () => stopService(services, 'jobs', resources, mode)],
    [mode === 'recover' ? 'task-disconnect' : 'task-close', () => stopService(services, 'taskControl', resources, mode)],
    ['ptc', () => stopService(services, 'ptc', resources, mode)],
    ['searches', () => resources.workspace.cancelSearches()],
    ['mcp', () => stopService(services, 'mcp', resources, mode)],
    ['native', () => context.options.native?.suspend()],
    ['browser', () => context.options.closeBrowser?.()],
  ]
  for (const [name, stop] of stages) {
    // Browser teardown persists its handoff; frozen stores must be reconciled first.
    if (mode === 'recover' && name === 'browser') continue
    if (context.stopped.has(name) || (name === 'task-disconnect' && context.stopped.has('task-close'))) continue
    await stop()
    context.stopped.add(name)
  }
}
