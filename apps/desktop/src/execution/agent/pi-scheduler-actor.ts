/** Scheduler actor lifecycle: admission, broker creation, failure settlement, close and finalization. */
import { randomUUID } from 'node:crypto'
import { browserAutomationPaused } from '../../capabilities/browser/browser-handoff.ts'
import { goalHost } from '../../automation/goals/goal-host.ts'
import { piExporter } from '../runtime/otlp-exporter.ts'
import { applyPiActorChange, projectPiActor } from './pi-actor.ts'
import { createPiBroker, type PiBroker } from './pi-broker.ts'
import { hasUnknownPiEffects } from './pi-recovery.ts'
import { schedulerBinding, schedulerCurrent } from './pi-scheduler-runtime.ts'
import type { SchedulerActorRun, SchedulerRuntime } from './pi-scheduler-contract.ts'
import type { ChildState, TaskState } from '@workspace/shared/tasks'

const actorAdmit = async (runtime: SchedulerRuntime, run: SchedulerActorRun): Promise<void> => {
  await runtime.admit()
  const latest = schedulerCurrent(runtime)
  const value = projectPiActor(latest, run.actor)
  if (run.runSignal.aborted || value.phase !== 'running' || (run.child && browserAutomationPaused(runtime.resources.scope, runtime.task, run.child.id))) throw new Error('Actor admission refused')
}

const createSchedulerBroker = (runtime: SchedulerRuntime, run: SchedulerActorRun): PiBroker =>
  createPiBroker({
    resources: runtime.resources,
    task: run.root,
    signal: run.runSignal,
    admit: () => actorAdmit(runtime, run),
    childId: run.child?.id,
    closeBrowser: runtime.options.closeBrowser ? () => runtime.options.closeBrowser!(run.root, run.child?.id) : undefined,
    browserFactory: runtime.options.browser ? (signal) => runtime.options.browser!(schedulerCurrent(runtime), run.child?.id, signal) : undefined,
    evaluation: { ...runtime.options.evaluation, runId: run.runId },
  })

const closeActor = async (runtime: SchedulerRuntime, run: SchedulerActorRun, broker: PiBroker): Promise<void> => {
  await runtime.resources.ptc?.invalidate({ sessionId: projectPiActor(schedulerCurrent(runtime), run.actor).agent.sessionId })
  if (run.child) await runtime.resources.jobs?.disposeOwner(projectPiActor(schedulerCurrent(runtime), run.actor).agent.sessionId)
  await broker.close(true)
  const sessionId = projectPiActor(schedulerCurrent(runtime), run.actor).agent.sessionId
  runtime.options.releasePiAgent?.(sessionId)
  runtime.resources.workspace?.releaseSession(sessionId)
}

const handleActorFailure = async (runtime: SchedulerRuntime, run: SchedulerActorRun): Promise<void> => {
  if (!run.child && !run.runSignal.aborted && runtime.resources.conversations) {
    const session = runtime.resources.conversations.find(runtime.task.taskId)
    if (session) goalHost(runtime.resources.conversations).disarm(session.id)
  }
  await runtime.resources.updateTask(runtime.task.taskId, (saved) => {
    if (saved.version !== runtime.task.version || saved.attempt !== runtime.task.attempt || (run.child && saved.children.find((row) => row.id === run.child!.id)?.attempt !== run.child.attempt))
      return saved
    const value = projectPiActor(saved, run.actor)
    if (value.phase !== 'running') return saved
    return applyPiActorChange(saved, run.actor, { ...value, phase: run.runSignal.aborted ? 'paused' : 'requires_review', agent: { ...value.agent, status: 'stopped' } }, 0)
  })
}

const runSchedulerActor = async (runtime: SchedulerRuntime, run: SchedulerActorRun): Promise<void> => {
  if (run.child) runtime.resources.jobs?.attachOwner(projectPiActor(schedulerCurrent(runtime), run.actor).agent.sessionId)
  const broker = createSchedulerBroker(runtime, run)
  if (!run.child) runtime.latches.mainBroker = broker
  run.closeRef.close = () => closeActor(runtime, run, broker)
  try {
    await actorAdmit(runtime, run)
    await broker.prepare()
    const value = projectPiActor(schedulerCurrent(runtime), run.actor)
    if (run.settleOnly || (value.agent.draft && value.agent.status === 'stopped')) await broker.handle({ kind: 'settle', failed: false })
    else
      await runtime.runPi(
        {
          runId: run.runId,
          ...(run.child ? { childId: run.id } : {}),
          taskId: runtime.task.taskId,
          version: runtime.task.version,
          attempt: run.child?.attempt ?? runtime.task.attempt,
          mode: value.agent.mode,
        },
        broker.handle,
        run.runSignal,
      )
  } catch {
    await handleActorFailure(runtime, run)
  } finally {
    await broker.close()
    piExporter?.send(runtime.resources.readTask(runtime.task.taskId), run.runId)
  }
}

const settleAbortedChild = async (runtime: SchedulerRuntime, run: SchedulerActorRun): Promise<void> => {
  const child = run.child!
  const settled = runtime.resources.readTask(runtime.task.taskId).children.find((row) => row.id === run.id)
  if (!runtime.signal.aborted && run.runSignal.aborted && settled?.work?.subagent && !settled.work.disposed && settled.work.agent.execution?.outcome === 'aborted') {
    await runtime.resources.updateTask(runtime.task.taskId, (saved) => ({
      ...saved,
      children: saved.children.map((row) => {
        if (row.id !== run.id || row.attempt !== child.attempt || row.work?.disposed || row.work?.agent.execution?.outcome !== 'aborted') return row
        const waiting = runtime.activations.awaitingChildren(saved, run.id) || row.work.agent.pendingInputs.length > 0
        return {
          ...row,
          phase: hasUnknownPiEffects(saved, run.id) ? 'requires_review' : waiting ? 'running' : 'cancelled',
          work: { ...row.work, agent: { ...row.work.agent, status: waiting ? 'waiting_children' : 'stopped' } },
        }
      }),
    }))
  }
}

const shouldParkChild = (runtime: SchedulerRuntime, run: SchedulerActorRun, latest: ChildState | undefined): boolean =>
  !runtime.signal.aborted &&
  !latest?.work?.disposed &&
  !runtime.activations.isClosing(runtime.task, run.id) &&
  (((latest?.phase === 'running' || (latest?.work?.subagent && latest.phase === 'requires_review' && runtime.activations.awaitingChildren(schedulerCurrent(runtime), run.id))) &&
    latest.work?.agent.status === 'waiting_children') ||
    (latest?.phase === 'waiting' && latest.work?.agent.status === 'waiting_human'))

const finalizeChildActor = async (runtime: SchedulerRuntime, run: SchedulerActorRun): Promise<void> => {
  await settleAbortedChild(runtime, run)
  const latest = runtime.resources.readTask(runtime.task.taskId).children.find((row) => row.id === run.id)
  if (shouldParkChild(runtime, run, latest)) runtime.activations.park(runtime.task, run.id, run.closeRef.close)
  else {
    await run.closeRef.close()
    runtime.activations.release(runtime.task, run.id)
  }
}

const finalizeMainActor = (runtime: SchedulerRuntime): void => {
  const latest = schedulerCurrent(runtime)
  runtime.activations.attach(latest, (): void => {
    runtime.options.releasePiAgent?.(latest.agent!.sessionId)
    runtime.resources.workspace?.releaseSession(latest.agent!.sessionId)
  })
}

const finalizeSchedulerActor = async (runtime: SchedulerRuntime, run: SchedulerActorRun): Promise<void> => {
  try {
    if (run.child) await finalizeChildActor(runtime, run)
    else finalizeMainActor(runtime)
  } finally {
    runtime.running.delete(run.id)
    runtime.notify()
  }
}

/** Start one root or child actor driver unless its id is already running. */
export const startSchedulerActor = (runtime: SchedulerRuntime, root: TaskState, child?: ChildState, settleOnly = false): void => {
  const id = child?.id ?? root.taskId
  if (runtime.running.has(id)) return
  const abort = new AbortController()
  const runSignal = AbortSignal.any([runtime.signal, ...(child ? [] : [runtime.options.turnSignal ?? runtime.signal]), abort.signal])
  const actor = schedulerBinding(child)
  if (child) runtime.activations.bind(root, id, abort)
  const runId = randomUUID()
  const run: SchedulerActorRun = { id, child, root, actor, abort, runSignal, settleOnly, runId, closeRef: { close: async (): Promise<void> => {} } }
  const done = runSchedulerActor(runtime, run).finally(() => finalizeSchedulerActor(runtime, run))
  runtime.running.set(id, { abort, done })
  if (child) runtime.activations.track(root, id, done)
}
