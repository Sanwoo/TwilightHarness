/** Scheduler main loop: reconciliation, turn-idle reporting, closing claims and child admission. */
import { type ChildState, emptyDependencies, mergeDependencies, type TaskState } from '@workspace/shared/tasks'
import { hasUnknownPiEffects } from './pi-recovery.ts'
import { startSchedulerActor } from './pi-scheduler-actor.ts'
import type { SchedulerRuntime } from './pi-scheduler-contract.ts'
import { deliverSchedulerFollowup, joinScheduler } from './pi-scheduler-joins.ts'
import { schedulerBlob, schedulerCurrent, schedulerSettings, schedulerTerminal } from './pi-scheduler-runtime.ts'
import { subagentHost } from './subagent-host.ts'

const reportTurnIdle = async (runtime: SchedulerRuntime, root: TaskState): Promise<void> => {
  const { options, latches, running } = runtime
  if (!latches.turnIdleReported && !running.has(root.taskId) && (options.turnSignal?.aborted || schedulerTerminal(root))) {
    // A finite Pi activation may already be parked while this Turn awaits its children.
    if (options.turnSignal?.aborted) await latches.mainBroker?.close()
    latches.turnIdleReported = true
    options.onTurnIdle?.()
  }
}

const reconcileSchedulerState = async (runtime: SchedulerRuntime, root: TaskState): Promise<TaskState> => {
  let currentRoot = root
  while (await joinScheduler(runtime, currentRoot)) currentRoot = schedulerCurrent(runtime)
  while (await subagentHost(runtime.resources).settle(currentRoot)) currentRoot = schedulerCurrent(runtime)
  while (await deliverSchedulerFollowup(runtime, currentRoot)) currentRoot = schedulerCurrent(runtime)
  for (const child of currentRoot.children.filter((row) => !!row.work?.delegation)) while (await joinScheduler(runtime, schedulerCurrent(runtime), child)) currentRoot = schedulerCurrent(runtime)
  return currentRoot
}

const closingCandidates = (runtime: SchedulerRuntime, root: TaskState): ChildState[] =>
  root.children.filter(
    (row) =>
      row.work?.subagent &&
      !row.work.disposed &&
      runtime.activations.has(root, row.id) &&
      !runtime.activations.isClosing(root, row.id) &&
      (row.phase === 'cancelled' || (['running', 'requires_review'].includes(row.phase) && row.work.agent.status === 'waiting_children' && row.work.agent.execution?.outcome === 'aborted')),
  )

const shouldSkipClosing = (runtime: SchedulerRuntime, root: TaskState, child: ChildState): boolean =>
  runtime.running.has(child.id) || (!hasUnknownPiEffects(root, child.id) && child.work!.agent.pendingInputs.length > 0) || runtime.activations.awaitingChildren(root, child.id)

const claimClosingChild = async (runtime: SchedulerRuntime, child: ChildState): Promise<boolean> => {
  let claimed = false
  await runtime.resources.updateTask(runtime.task.taskId, (saved) => ({
    ...saved,
    children: saved.children.map((row) => {
      if (
        row.id !== child.id ||
        row.attempt !== child.attempt ||
        !['running', 'requires_review', 'cancelled'].includes(row.phase) ||
        !row.work ||
        row.work.disposed ||
        (row.phase !== 'cancelled' && (row.work.agent.status !== 'waiting_children' || row.work.agent.execution?.outcome !== 'aborted'))
      )
        return row
      const unknownEffects = hasUnknownPiEffects(saved, row.id)
      if ((!unknownEffects && row.work.agent.pendingInputs.length) || runtime.activations.awaitingChildren(saved, row.id)) return row
      claimed = runtime.activations.claimClose(saved, row.id, row.attempt)
      return claimed
        ? {
            ...row,
            phase: unknownEffects ? 'requires_review' : 'cancelled',
            work: { ...row.work, agent: { ...row.work.agent, status: 'stopped' } },
          }
        : row
    }),
  }))
  return claimed
}

const finalizeClosingChildren = async (runtime: SchedulerRuntime, root: TaskState): Promise<{ root: TaskState; finalized: boolean }> => {
  let finalized = false
  for (const child of closingCandidates(runtime, root)) {
    if (shouldSkipClosing(runtime, root, child)) continue
    const claimed = await claimClosingChild(runtime, child)
    if (claimed) {
      await runtime.activations.finishClose(runtime.task, child.id, child.attempt)
      finalized = true
    }
    root = schedulerCurrent(runtime)
  }
  return { root, finalized }
}

const hasPendingDependency = (root: TaskState, child: ChildState): boolean => child.work!.dependencies.some((id) => root.children.some((row) => row.id === id && !schedulerTerminal(row)))

const hasFailedDependency = (root: TaskState, child: ChildState): boolean => child.work!.dependencies.some((id) => root.children.some((row) => row.id === id && row.phase !== 'completed'))

const parkedChildUnavailable = (runtime: SchedulerRuntime, root: TaskState, child: ChildState): boolean => {
  const parked = child.work!.agent.status === 'waiting_children'
  return parked && (child.phase !== 'running' || !child.work!.subagent || !runtime.activations.has(root, child.id) || runtime.activations.awaitingChildren(root, child.id))
}

const exceedsEvaluationConcurrency = (runtime: SchedulerRuntime, root: TaskState): boolean =>
  !!runtime.options.evaluation?.concurrency && [...runtime.running.keys()].filter((id) => id !== root.taskId).length >= runtime.options.evaluation.concurrency

const shouldSkipChildStart = (runtime: SchedulerRuntime, root: TaskState, child: ChildState): boolean =>
  runtime.running.has(child.id) ||
  child.work!.agent.status === 'waiting_human' ||
  runtime.activations.isClosing(root, child.id) ||
  parkedChildUnavailable(runtime, root, child) ||
  !['ready', 'running'].includes(child.phase) ||
  exceedsEvaluationConcurrency(runtime, root) ||
  hasPendingDependency(root, child)

const resolveStartRejection = (
  runtime: SchedulerRuntime,
  child: ChildState,
  failedDependency: boolean,
  resident: boolean,
  reserve: (id: string, parentId: string, attempt: number, capacity: number) => boolean,
): string | null => {
  if (failedDependency) return 'DEPENDENCY_NOT_ADMITTED'
  if (resident) return null
  const settings = schedulerSettings(runtime)
  if (child.work!.depth > settings.maxDepth) return 'DEPTH_LIMIT_REACHED'
  return reserve(child.id, child.work!.parentId, child.attempt, settings.maxActiveSubagents) ? null : 'ACTIVATION_LIMIT_REACHED'
}

const applyChildStartUpdate = (runtime: SchedulerRuntime, saved: TaskState, child: ChildState, rejection: string | null, parked: boolean): TaskState => {
  if (rejection)
    return {
      ...saved,
      children: saved.children.map((row) => (row.id === child.id ? { ...row, phase: 'cancelled', work: { ...row.work!, startRejection: rejection, summary: rejection } } : row)),
    }
  const value = saved.children.find((row) => row.id === child.id)!
  const dependencies = value.work!.dependencies.map((id) => saved.children.find((row) => row.id === id)!)
  const pendingInputs =
    value.phase === 'ready' && dependencies.length
      ? [
          schedulerBlob(
            runtime,
            `${runtime.resources.readArtifact(runtime.task.projectId, value.work!.agent.prompt)}\nDependency results: ${JSON.stringify(dependencies.map((row) => ({ id: row.id, summary: row.work!.summary })))}`,
          ),
          ...value.work!.agent.pendingInputs,
        ]
      : value.work!.agent.pendingInputs
  return {
    ...saved,
    children: saved.children.map((row) =>
      row.id === child.id
        ? {
            ...row,
            phase: 'running',
            work: {
              ...row.work!,
              agent: {
                ...row.work!.agent,
                ...(parked && pendingInputs.length ? { status: 'idle' as const, draft: null } : {}),
                inputs: mergeDependencies(
                  row.work!.agent.inputs ?? emptyDependencies(),
                  ...dependencies.map((dependency) => dependency.work!.agent.inputs ?? { ...emptyDependencies(), complete: false }),
                ),
                sources: [...new Set([...row.work!.agent.sources, ...dependencies.flatMap((row) => row.work!.agent.sources)])],
                pendingInputs,
                inputIds: [...new Set([...row.work!.agent.inputIds, ...dependencies.filter((row) => row.work?.role === 'browser').flatMap((row) => row.work!.agent.sources)])],
              },
            },
          }
        : row,
    ),
  }
}

const admitChildStart = async (runtime: SchedulerRuntime, root: TaskState, child: ChildState): Promise<TaskState> => {
  const parked = child.work!.agent.status === 'waiting_children'
  const failedDependency = hasFailedDependency(root, child)
  return runtime.activations.admit(root, async (reserve) => {
    const resident = runtime.activations.has(root, child.id)
    const rejection = resolveStartRejection(runtime, child, failedDependency, resident, reserve)
    const state = await runtime.resources.updateTask(runtime.task.taskId, (saved) => applyChildStartUpdate(runtime, saved, child, rejection, parked))
    return { state, accepted: rejection ? [] : [child.id] }
  })
}

const startEligibleChildren = async (runtime: SchedulerRuntime, root: TaskState): Promise<boolean> => {
  let refused = false
  for (const child of root.children.filter((row) => !!row.work && !schedulerTerminal(row))) {
    if (shouldSkipChildStart(runtime, root, child)) continue
    const started = await admitChildStart(runtime, root, child)
    const startedChild = started.children.find((row) => row.id === child.id)!
    if (startedChild.phase === 'cancelled') {
      refused = true
      continue
    }
    startSchedulerActor(runtime, started, startedChild, child.work!.agent.status === 'waiting_children' && !child.work!.agent.pendingInputs.length)
  }
  return refused
}

const finishWhenIdle = async (runtime: SchedulerRuntime): Promise<boolean> => {
  if (runtime.running.size) return false
  const latest = schedulerCurrent(runtime)
  if (latest.phase === 'running' && latest.agent?.status === 'waiting_children') {
    const phase = latest.children.some((row) => row.phase === 'waiting' && row.work?.agent.status === 'waiting_human') ? 'waiting' : 'paused'
    await runtime.resources.updateTask(runtime.task.taskId, (saved) => ({ ...saved, phase }))
  }
  return true
}

const abortScheduler = async (runtime: SchedulerRuntime): Promise<void> => {
  for (const active of runtime.running.values()) active.abort.abort()
  await Promise.allSettled([...runtime.running.values()].map((active) => active.done))
}

/** Run the root scheduler loop until abort, turn idle or cancellation of all actors. */
export const runSchedulerLoop = async (runtime: SchedulerRuntime): Promise<void> => {
  await runtime.admit()
  for (;;) {
    runtime.latches.changed = Promise.withResolvers<void>()
    let root = schedulerCurrent(runtime)
    if (runtime.signal.aborted) {
      await abortScheduler(runtime)
      return
    }
    await reportTurnIdle(runtime, root)
    root = await reconcileSchedulerState(runtime, root)
    const closing = await finalizeClosingChildren(runtime, root)
    root = closing.root
    if (closing.finalized) continue
    if (!runtime.options.turnSignal?.aborted && root.phase === 'running' && !runtime.running.has(root.taskId) && ['idle', 'running'].includes(root.agent!.status)) startSchedulerActor(runtime, root)
    if (await startEligibleChildren(runtime, root)) continue
    if (await finishWhenIdle(runtime)) return
    await Promise.race([runtime.latches.changed.promise, ...[...runtime.running.values()].map((active) => active.done)])
  }
}
