import type { LocalNotice, LocalScopeInput, LocalSnapshot, ModelCatalogChange, TaskState } from '@workspace/shared'
import { createSerialQueue } from '@workspace/shared/common'
import { defaultPtcSettings } from '@workspace/shared/capabilities'
import { type BrowserSession } from '../capabilities/browser/browser-session.ts'
import { operationApprovals } from '../execution/approvals/operation-approvals.ts'
import { actorActivations } from '../execution/agent/actor-activations.ts'
import { runPiScheduler } from '../execution/agent/pi-scheduler.ts'
import { createTaskController, type TurnControl } from '../execution/control/task-controller.ts'
import type { PiOperation, PiReply, PiRun } from '../execution/runtime/runtime-protocol.ts'
import { createForge } from '../capabilities/forge/forge-service.ts'
import { createJobs } from '../automation/jobs/job-host.ts'
import { createMcpService } from '../capabilities/mcp/mcp-service.ts'
import { type NativeService } from '../capabilities/native/native-service.ts'
import { type PluginManager } from '../extensions/plugins/plugin-manager.ts'
import { type ProcessHost } from '../platform/process/process-host.ts'
import { createProcessTools } from '../platform/process/process-tools.ts'
import { createPtcHost } from '../execution/ptc/ptc-host.ts'
import { createSchedules } from '../automation/schedules/schedule-host.ts'
import { LocalOperationError } from '../storage/local-error.ts'
import { createWorkflowHost } from '../automation/workflows/workflow-host.ts'
import { createWorktrees } from '../capabilities/worktrees/worktree-service.ts'
import type { PluginRuntime } from './plugin-runtime.ts'
import { localDirectory, type LocalIdentity } from './profile.ts'

import type { SecretCrypto } from '../storage/credential-storage.ts'
import { openProfileResources, type OpenedProfile, type ProfileResources } from './profile-resources.ts'

interface ControllerOptions extends PluginRuntime {
  native?: NativeService
  plugins?: PluginManager
  processHost?: ProcessHost
  restoreBrowser?: (resources: ProfileResources, verify: () => Promise<void>) => Promise<void>
  closeBrowser?: () => Promise<void>
  closeSessionBrowser?: (resources: ProfileResources, task: TaskState, childId?: string) => Promise<void>
  browser?: (resources: ProfileResources, task: TaskState, childId: string | undefined, verify: () => Promise<void>, signal: AbortSignal) => Promise<BrowserSession>
  runPi?: (run: PiRun, handle: (operation: PiOperation) => Promise<PiReply>, signal: AbortSignal) => Promise<void>
  releasePiAgent?: (sessionId: string) => void
  userData: string
  crypto: SecretCrypto
  platform: string
  identity: LocalIdentity
  stopRuntime: () => Promise<void>
  startRuntime: () => void
  publish: (notice: LocalNotice) => void
  haltRuntime?: () => Promise<void>
}
type TransientResources = Pick<ProfileResources, 'scope' | 'projectSnapshot' | 'findTask'>
export interface ProfileController extends Pick<PluginRuntime, 'pluginHost'> {
  onModelCatalogChange: (listener: (change: ModelCatalogChange) => void) => () => void
  readTransient: <T>(scope: LocalScopeInput, read: (resources: TransientResources) => T) => Promise<T>
  serial: <T>(operation: () => Promise<T>) => Promise<T>
  use: <T>(operation: (resources: ProfileResources) => Promise<T> | T) => Promise<T>
  shutdown: () => Promise<void>
  activeScheduleCount: () => number
  resume: () => Promise<void>
  disconnect: (runtimeLost?: boolean) => Promise<void>
  verify: () => Promise<void>
  recover: (input: LocalScopeInput) => Promise<LocalSnapshot>
  maintain: <T>(operation: (directory: string, identity: LocalIdentity, historyRoot: string) => Promise<T>) => Promise<T>
}

/** Serialize profile boundaries and local actions so delayed work can never reach the next profile. */
export const createProfileController = (options: ControllerOptions): ProfileController => {
  const queue = createSerialQueue()
  let current: OpenedProfile | undefined
  let phase: 'closed' | 'opening' | 'ready' | 'suspended' | 'recovering' | 'closing' | 'releasing' = 'closed'
  let connection: 'online' | 'sleeping' | 'lost' = 'online'
  let quitting = false
  let shutdownWork: Promise<void> | undefined
  let recoveryScope: LocalScopeInput | undefined
  let taskCloseStarted = false
  let retiringRuntime = false
  const stopped = new Set<string>()
  const catalogListeners = new Set<(change: ModelCatalogChange) => void>()
  /** The process owns one profile; shutdown and suspension revoke admission before any new work. */
  const verify = async (): Promise<void> => {
    if (quitting || !current || phase !== 'ready' || connection !== 'online') throw new LocalOperationError('Profile scope or Runtime generation expired')
    current.resources.revision()
  }
  /** Order profile admission, dialogs, mutations and lifecycle changes under a single admission queue. */
  const serial = <T>(operation: () => Promise<T>): Promise<T> => {
    return queue.run((): Promise<T> => {
      if (quitting) throw new Error('Application is stopping')
      return operation()
    })
  }
  /** Successful stops belong to these instances until assembly replaces them. */
  const quiesce = async (mode: 'close' | 'recover'): Promise<void> => {
    if (!current) return
    const { resources, storage } = current
    if (!stopped.has('schedules')) resources.schedules?.suspend()
    const stages: [string, () => Promise<void> | undefined][] = [
      ['forge', () => resources.forge?.close()],
      ['schedules', () => resources.schedules?.dispose()],
      ['approvals', () => (storage.writable() ? operationApprovals(resources).cancel() : undefined)],
      ['jobs', () => resources.jobs?.close()],
      [
        mode === 'recover' ? 'task-disconnect' : 'task-close',
        () => {
          if (mode === 'recover') return resources.taskControl?.disconnect('recover')
          taskCloseStarted = !!resources.taskControl
          return resources.taskControl?.close()
        },
      ],
      ['ptc', () => resources.ptc?.close()],
      ['searches', () => resources.workspace.cancelSearches()],
      ['mcp', () => resources.mcp?.close()],
      ['native', () => options.native?.suspend()],
      ['browser', () => options.closeBrowser?.()],
    ]
    for (const [name, stop] of stages) {
      // Browser teardown persists its handoff; frozen stores must be reconciled first.
      if (mode === 'recover' && name === 'browser') continue
      if (stopped.has(name) || (name === 'task-disconnect' && stopped.has('task-close'))) continue
      await stop()
      stopped.add(name)
    }
  }
  /** Keep checkpoint write authority until Runtime has acknowledged its final save. */
  const detach = async (): Promise<void> => {
    if (!current) {
      phase = 'closed'
      return
    }
    if (phase !== 'releasing') {
      phase = 'closing'
      await quiesce('close')
      if (!stopped.has('runtime')) {
        await options.stopRuntime()
        stopped.add('runtime')
      }
      current.storage.freeze()
      await current.storage.seal()
      phase = 'releasing'
    }
    await current.storage.release()
    current = undefined
    recoveryScope = undefined
    taskCloseStarted = false
    stopped.clear()
    phase = 'closed'
    options.publish({ version: 1, cleared: true })
  }
  /** Runtime services belong to the opened resource scope, both on startup and recovery. */
  const assemble = async (resources: ProfileResources): Promise<void> => {
    if (stopped.has('task-close')) resources.taskControl = undefined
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
    stopped.delete('task-close')
    taskCloseStarted = false
    resources.jobs = createJobs(resources)
    stopped.delete('jobs')
    if (!options.processHost) return
    resources.mcp = createMcpService(resources.mcpSettings, options.processHost, resources.registry, resources.mcpCatalog)
    stopped.delete('mcp')
    resources.processes = createProcessTools(options.processHost, resources.workspace, resources.jobs)
    resources.workflow = createWorkflowHost(resources, options.processHost)
    resources.ptc = createPtcHost(options.processHost, resources.workspace, () => resources.executionSettings().settings.ptc ?? defaultPtcSettings())
    stopped.delete('ptc')
    resources.worktrees = createWorktrees(resources, options.processHost)
    resources.forge = createForge(resources, options.processHost)
    stopped.delete('forge')
  }
  /** Rebuild under the private scope before allowing external work or schedule delivery. */
  const activate = async (resources: ProfileResources): Promise<void> => {
    const scope = { ...resources.scope }
    stopped.delete('browser')
    await options.restoreBrowser?.(resources, async (): Promise<void> => resources.assertScope(scope))
    stopped.delete('runtime')
    options.startRuntime()
    stopped.delete('task-disconnect')
    await resources.taskControl?.reconnect()
    resources.schedules = createSchedules(resources)
    stopped.delete('schedules')
    stopped.delete('native')
    phase = 'ready'
    if (connection === 'online' && !quitting) resources.schedules.requestDrive()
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
        await verify()
        const resources = current!.resources
        resources.assertScope(scope)
        return read(resources)
      }),
    /** Exit confirmation must not hydrate a closed profile or resume a suspended execution. */
    activeScheduleCount: (): number => {
      return current?.resources.scheduleStore.read().tasks.filter((task) => task.status === 'active').length ?? 0
    },
    /** Stop execution, checkpoint and release all owners before touching profile files exclusively. */
    maintain: <T>(operation: (directory: string, identity: LocalIdentity, historyRoot: string) => Promise<T>): Promise<T> =>
      serial(async (): Promise<T> => {
        if (!current) throw new Error('Open the original profile before maintenance')
        const directory = localDirectory(options.userData, options.identity)
        const historyRoot = current.resources.historyRoot
        await detach()
        return operation(directory, options.identity, historyRoot)
      }),
    /** Revoke execution immediately, then serialize cleanup with any in-progress profile transition. */
    disconnect: (runtimeLost = false): Promise<void> => {
      if (runtimeLost && retiringRuntime) return Promise.resolve()
      connection = runtimeLost || connection === 'lost' ? 'lost' : 'sleeping'
      return serial(async (): Promise<void> => {
        if (!current || phase === 'closing' || phase === 'releasing') return
        phase = 'suspended'
        const { resources } = current
        try {
          resources.schedules?.suspend()
          await options.native?.suspend()
          await resources.taskControl?.disconnect()
          await resources.workspace.cancelSearches()
          await resources.ptc?.invalidate()
          if (connection === 'lost') {
            if (!stopped.has('jobs')) {
              await resources.jobs?.close()
              stopped.add('jobs')
            }
            actorActivations(resources.scope).detach()
          }
        } catch (error: unknown) {
          connection = 'lost'
          throw error
        }
      })
    },
    /** OS resume preserves the existing storage and Runtime generation. */
    resume: (): Promise<void> =>
      serial(async (): Promise<void> => {
        if (!current && phase === 'closed') {
          connection = 'online'
          return
        }
        if (phase === 'ready' && connection === 'online') return
        if (!current || phase !== 'suspended' || connection === 'lost' || !current.storage.writable()) throw new LocalOperationError('Profile lifecycle requires recovery or shutdown retry')
        connection = 'online'
        try {
          await current.resources.taskControl?.reconnect()
          phase = 'ready'
          if (connection === 'online') current.resources.schedules?.requestDrive()
        } catch (error: unknown) {
          connection = 'lost'
          throw error
        }
      }),
    /** Retain the original recovery request across a generation change until the entire rebuild succeeds. */
    recover: (input: LocalScopeInput): Promise<LocalSnapshot> =>
      serial(async (): Promise<LocalSnapshot> => {
        if (!current) throw new LocalOperationError('Profile scope or Runtime generation expired')
        if (phase === 'releasing') throw new LocalOperationError('Profile stores are being released; retry shutdown and restart the application')
        const expected = recoveryScope ?? current.resources.scope
        if (input.scopeId !== expected.scopeId || input.generation !== expected.generation) throw new LocalOperationError('Profile scope or Runtime generation expired')
        recoveryScope ??= { ...input }
        phase = 'recovering'
        connection = 'online'
        const { resources, storage } = current
        try {
          await quiesce('recover')
          storage.freeze()
          if (!stopped.has('runtime')) {
            retiringRuntime = true
            try {
              await (options.haltRuntime ?? options.stopRuntime)()
            } finally {
              retiringRuntime = false
            }
            stopped.add('runtime')
          }
          actorActivations(resources.scope).detach()
          await storage.reconcile()
          if (!stopped.has('browser')) {
            await options.closeBrowser?.()
            stopped.add('browser')
          }
          // close() may have retired its driver before a frozen store rejected the durable pause.
          if (taskCloseStarted && !stopped.has('task-close')) {
            await resources.taskControl?.close()
            stopped.add('task-close')
          }
          stopped.delete('approvals')
          stopped.delete('searches')
          await assemble(resources)
          await activate(resources)
          const restored = resources.snapshot()
          recoveryScope = undefined
          return restored
        } catch (error: unknown) {
          phase = 'recovering'
          storage.freeze()
          throw error
        }
      }),
    verify,
    /** Only an unopened profile is hydrated implicitly; suspension and failed boundaries need explicit action. */
    use: <T>(operation: (resources: ProfileResources) => Promise<T> | T): Promise<T> =>
      serial(async (): Promise<T> => {
        if (phase === 'closed') {
          phase = 'opening'
          try {
            current = await openProfileResources(options, options.userData, options.identity, options.crypto, options.platform, options.publish, (change): void => {
              if (!quitting && phase === 'ready' && connection === 'online') catalogListeners.forEach((listener) => listener(change))
            })
            current.resources.native = options.native
            current.resources.plugins = options.plugins
            await assemble(current.resources)
            await activate(current.resources)
          } catch (error: unknown) {
            try {
              await detach()
            } catch (cleanup: unknown) {
              throw new AggregateError([error, cleanup], 'Profile startup and cleanup failed', { cause: cleanup })
            }
            throw error
          }
        }
        if (phase !== 'ready') throw new LocalOperationError('Profile lifecycle requires recovery or shutdown retry')
        await verify()
        return operation(current!.resources)
      }),
    /** Concurrent/repeated quits share progress, and failed quits keep ownership for an explicit retry. */
    shutdown: (): Promise<void> => {
      quitting = true
      shutdownWork ??= queue.run(detach).catch((error: unknown): never => {
        quitting = false
        shutdownWork = undefined
        throw error
      })
      return shutdownWork
    },
  }
}
