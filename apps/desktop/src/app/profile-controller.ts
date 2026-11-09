import { createWorkflowHost } from '../workflows/workflow-host.ts'
import { createMcpService } from '../mcp/mcp-service.ts'
import type { PluginRuntime } from './plugin-runtime.ts'
import { createSerialQueue } from '../storage/serial-queue.ts'
import { createSchedules } from '../schedules/schedule-host.ts'
import { actorActivations } from '../execution/agent/actor-activations.ts'
import { createForge } from '../forge/forge.ts'
import { createWorktrees } from '../worktrees/worktree.ts'
import { createProcessTools } from '../process/process-tools.ts'
import { createPtcHost } from '../ptc/ptc-host.ts'
import { defaultPtcSettings, type TaskState, type LocalNotice, type LocalScopeInput, type LocalSnapshot, type ModelCatalogChange } from '@workspace/shared'
import { createJobs } from '../jobs/job-host.ts'
import { LocalOperationError } from '../storage/local-error.ts'
import type { PiOperation, PiReply, PiRun } from '../execution/runtime/runtime-protocol.ts'
import { createTaskController, type TurnControl } from '../execution/control/task-controller.ts'
import { runPiScheduler } from '../execution/agent/pi-scheduler.ts'

import { openProfileResources, localDirectory, type LocalIdentity, type ProfileResources } from './profile-services.ts'
import type { SecretCrypto } from '../storage/credential-storage.ts'

interface ControllerOptions extends PluginRuntime {
  native?: import('../native/native-service.ts').NativeService
  plugins?: import('../plugins/plugin-manager.ts').PluginManager
  processHost?: import('../process/process-host.ts').ProcessHost
  restoreBrowser?: (resources: ProfileResources, verify: () => Promise<void>) => Promise<void>
  closeBrowser?: () => Promise<void>
  closeSessionBrowser?: (resources: ProfileResources, task: TaskState, childId?: string) => Promise<void>
  browser?: (
    resources: ProfileResources,
    task: TaskState,
    childId: string | undefined,
    verify: () => Promise<void>,
    signal: AbortSignal,
  ) => Promise<import('../browser/browser-session.ts').BrowserSession>
  runPi?: (run: PiRun, handle: (operation: PiOperation) => Promise<PiReply>, signal: AbortSignal) => Promise<void>
  releasePiAgent?: (sessionId: string) => void
  userData: string
  crypto: SecretCrypto
  platform: string
  identity: LocalIdentity
  stopRuntime: () => Promise<void>
  startRuntime: () => void
  publish: (notice: LocalNotice) => void
  resetRuntime?: () => Promise<void>
  haltRuntime?: () => Promise<void>
}
type TransientResources = Pick<ProfileResources, 'scope' | 'projectSnapshot' | 'findTask'>
export interface ProfileController extends Pick<PluginRuntime, 'pluginHost'> {
  onModelCatalogChange: (listener: (change: ModelCatalogChange) => void) => () => void
  readTransient: <T>(scope: LocalScopeInput, read: (resources: TransientResources) => T) => Promise<T>
  serial: <T>(operation: () => Promise<T>) => Promise<T>
  use: <T>(operation: (resources: ProfileResources) => Promise<T> | T) => Promise<T>
  shutdown: () => Promise<void>
  disconnect: (runtimeLost?: boolean) => Promise<void>
  verify: () => Promise<void>
  recover: (input: LocalScopeInput) => Promise<LocalSnapshot>
  maintain: <T>(operation: (directory: string, identity: LocalIdentity, historyRoot: string) => Promise<T>) => Promise<T>
}

/** Serialize profile boundaries and local actions so delayed work can never reach the next profile. */
export const createProfileController = (options: ControllerOptions): ProfileController => {
  const queue = createSerialQueue()
  let current: ProfileResources | undefined
  let quitting = false
  let admitted = false
  let lifecyclePending = false
  const catalogListeners = new Set<(change: ModelCatalogChange) => void>()
  /** The process owns one profile; shutdown and suspension revoke admission before any new work. */
  const verify = async (): Promise<void> => {
    if (quitting || !current || !admitted) throw new LocalOperationError('Profile scope or Runtime generation expired')
    current.revision()
  }
  /** Order profile admission, dialogs, mutations and lifecycle changes under a single admission queue. */
  const serial = <T>(operation: () => Promise<T>): Promise<T> => {
    return queue.run((): Promise<T> => {
      if (quitting) throw new Error('Application is stopping')
      return operation()
    })
  }
  /** Checkpoint Runtime first, then drain/seal local stores; failure keeps the old scope frozen. */
  const detach = async (): Promise<void> => {
    admitted = false
    lifecyclePending = true
    const hadCurrent = !!current
    await current?.quiesce()
    await options.native?.suspend()
    await options.closeBrowser?.()
    await options.stopRuntime()
    current?.suspend()
    if (current) {
      await current.seal()
      await current.close()
    }
    current = undefined
    lifecyclePending = false
    if (hadCurrent) options.publish({ version: 1, cleared: true })
  }
  /** Runtime services belong to the opened resource scope, both on startup and recovery. */
  const assemble = async (resources: ProfileResources): Promise<void> => {
    resources.taskControl ??= createTaskController({
      resources,
      deviceId: options.identity.deviceId,
      verify,
      /** Start only from a persisted host-owned command wake; Zustand subscriptions never execute tools. */
      agentExecutor: async (task: TaskState, signal: AbortSignal, admit: () => Promise<void>, turn: TurnControl): Promise<void> => {
        if (!options.runPi || !task.agent) throw new Error('Pi Runtime unavailable')
        await runPiScheduler({
          resources,
          task,
          signal,
          turnSignal: turn.signal,
          onTurnIdle: turn.onIdle,
          admit,
          runPi: options.runPi,
          releasePiAgent: options.releasePiAgent,
          closeBrowser: options.closeSessionBrowser ? (task, childId) => options.closeSessionBrowser!(resources, task, childId) : undefined,
          browser: options.browser ? (task, childId, signal) => options.browser!(resources, task, childId, verify, signal) : undefined,
        })
      },
    })
    resources.jobs = createJobs(resources)
    if (!options.processHost) return
    resources.mcp = createMcpService(resources.mcpSettings, options.processHost, resources.registry, resources.mcpCatalog)
    resources.processes = createProcessTools(options.processHost, resources.workspace, resources.jobs)
    resources.workflow = createWorkflowHost(resources, options.processHost)
    resources.ptc = createPtcHost(options.processHost, resources.workspace, () => resources.executionSettings().settings.ptc ?? defaultPtcSettings())
    resources.worktrees = createWorktrees(resources, options.processHost)
    resources.forge = createForge(resources, options.processHost)
  }
  return {
    pluginHost: options.pluginHost,
    onModelCatalogChange: (listener) => {
      catalogListeners.add(listener)
      return (): void => {
        catalogListeners.delete(listener)
      }
    },
    serial,
    /** Read only transient projections under a host-owned scope; never hydrate or perform effects. */
    readTransient: <T>(scope: LocalScopeInput, read: (resources: TransientResources) => T): Promise<T> =>
      serial(async (): Promise<T> => {
        if (!current || !admitted || current.scope.scopeId !== scope.scopeId || current.scope.generation !== scope.generation)
          throw new LocalOperationError('Profile scope or Runtime generation expired')
        current.revision()
        return read(current)
      }),
    /** Stop execution admission, checkpoint Runtime and drain/close stores before an exclusive maintenance operation. */
    maintain: <T>(operation: (directory: string, identity: LocalIdentity, historyRoot: string) => Promise<T>): Promise<T> =>
      serial(async (): Promise<T> => {
        const verified = options.identity
        if (!current) throw new Error('Open the original profile before maintenance')
        const directory = localDirectory(options.userData, verified)
        const historyRoot = current.historyRoot
        await detach()
        return operation(directory, verified, historyRoot)
      }),
    /** Pause control admission immediately on OS sleep or loss of a connection. */
    disconnect: async (runtimeLost = false): Promise<void> => {
      admitted = false
      await options.native?.suspend()
      const resources = current
      await resources?.disconnect(runtimeLost)
      if (runtimeLost && resources) actorActivations(resources.scope).detach()
    },
    /** Require the original host-owned identity before reconciling files and replacing Runtime. */
    recover: (input: LocalScopeInput): Promise<LocalSnapshot> =>
      serial(async (): Promise<LocalSnapshot> => {
        if (!current) throw new LocalOperationError('Profile scope or Runtime generation expired')
        if (input.scopeId !== current.scope.scopeId || input.generation !== current.scope.generation) throw new LocalOperationError('Profile scope or Runtime generation expired')
        admitted = false
        lifecyclePending = true
        try {
          await options.native?.suspend()
          await current.quiesce('recover')
          current.suspend()
          await options.haltRuntime?.()
          actorActivations(current.scope).detach()
          const restored = await current.recover(input)
          await assemble(current)
          await options.closeBrowser?.()
          admitted = true
          await options.restoreBrowser?.(current, verify)
          await options.resetRuntime?.()
          await current.taskControl?.reconnect()
          current.schedules = createSchedules(current)
          current.schedules.requestDrive()
          lifecyclePending = false
          return restored
        } catch (error: unknown) {
          admitted = false
          current.suspend()
          throw error
        }
      }),
    verify,
    /** Bind each access to the verified local profile identity, then hydrate its isolated scope. */
    use: <T>(operation: (resources: ProfileResources) => Promise<T> | T): Promise<T> =>
      serial(async (): Promise<T> => {
        const verified = options.identity
        if (lifecyclePending) throw new LocalOperationError('Profile lifecycle requires recovery or shutdown retry')
        if (!current) {
          current = await openProfileResources(options, options.userData, verified, options.crypto, options.platform, options.publish, (change): void => {
            if (!quitting && admitted) catalogListeners.forEach((listener) => listener(change))
          })
          try {
            current.native = options.native
            current.plugins = options.plugins
            await assemble(current)
            admitted = true
            await current.taskControl?.reconnect()
            await options.restoreBrowser?.(current, verify)
            options.startRuntime()
            current.schedules = createSchedules(current)
            current.schedules.requestDrive()
          } catch (error: unknown) {
            await detach()
            throw error
          }
        }
        admitted = true
        return operation(current)
      }),
    /** Drain admitted operations and block fresh admission while the application exits. */
    shutdown: async (): Promise<void> => {
      quitting = true
      await queue.drain()
      try {
        await detach()
      } catch (error: unknown) {
        quitting = false
        throw error
      }
    },
  }
}
