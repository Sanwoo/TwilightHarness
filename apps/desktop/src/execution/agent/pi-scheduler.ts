import type { BlobRef, ChildState, TaskState } from '@workspace/shared'
import { defaultExecutionSettings, emptyDependencies, mergeDependencies, taskTerminal } from '@workspace/shared/tasks'
import { inboxDelivery } from '@workspace/shared/sessions'
import { createHash, randomUUID } from 'node:crypto'
import { browserAutomationPaused } from '../../capabilities/browser/browser-handoff.ts'
import { goalHost } from '../../automation/goals/goal-host.ts'
import { piExporter } from '../runtime/otlp-exporter.ts'
import type { PiOperation, PiResponse, PiRun } from '../runtime/runtime-protocol.ts'
import { actorActivations } from './actor-activations.ts'
import { applyPiActorChange, projectPiActor, type PiActor } from './pi-actor.ts'
import { createPiBroker, type PiBroker, type PiEvaluationPolicy } from './pi-broker.ts'
import { hasUnknownPiEffects } from './pi-recovery.ts'
import type { PiResources } from './pi-resources.ts'
import { verifyPiInputs } from './pi-verifier.ts'
import { subagentHost } from './subagent-host.ts'

import type { BrowserSession } from '../../capabilities/browser/browser-session.ts'

interface PiSchedulerOptions {
  releasePiAgent?: (sessionId: string) => void
  evaluation?: PiEvaluationPolicy & { concurrency?: number }
  closeBrowser?: (task: TaskState, childId?: string) => Promise<void>
  browser?: (task: TaskState, childId: string | undefined, signal: AbortSignal) => Promise<BrowserSession>
  resources: PiResources
  task: TaskState
  /** Host lifetime; accepted children inherit this signal independently of the root Turn. */
  signal: AbortSignal
  /** Ordinary Stop cancels the root's model/tools while its owner remains attached. */
  turnSignal?: AbortSignal
  onTurnIdle?: () => void
  admit: () => Promise<void>
  runPi: (run: PiRun, handle: (operation: PiOperation) => Promise<PiResponse>, signal: AbortSignal) => Promise<void>
}
const terminal = (child: Pick<ChildState, 'phase'>): boolean => taskTerminal(child.phase)

/** One root owns independent actor drivers; sibling roots never share an execution mutex. */
export const runPiScheduler = async (options: PiSchedulerOptions): Promise<void> => {
  const { resources, task, signal, admit, runPi } = options
  const activations = actorActivations(resources.scope)
  const running = new Map<string, { abort: AbortController; done: Promise<void> }>()
  let changed = Promise.withResolvers<void>()
  let turnIdleReported = false
  let mainBroker: PiBroker | undefined
  const notify = (): void => {
    changed.resolve()
  }
  const unsubscribe = activations.subscribe(notify)
  options.turnSignal?.addEventListener('abort', notify, { once: true })
  const settings = (): ReturnType<typeof defaultExecutionSettings> => resources.executionSettings?.().settings ?? defaultExecutionSettings()
  const blob = (text: string): BlobRef => resources.writeArtifact({ ...resources.scope, projectId: task.projectId }, Buffer.from(text))
  const binding = (child?: ChildState): PiActor => (child?.work ? { kind: 'child', id: child.id, attempt: child.attempt, role: child.work.role } : { kind: 'main' })
  const current = (): TaskState => {
    const root = resources.readTask(task.taskId)
    if (root.version !== task.version || root.attempt !== task.attempt || root.generation !== task.generation || root.owner_device_id !== task.owner_device_id)
      throw new Error('Scheduler control boundary changed')
    return root
  }
  const start = (root: TaskState, child?: ChildState, settleOnly = false): void => {
    const id = child?.id ?? root.taskId
    if (running.has(id)) return
    const abort = new AbortController()
    const runSignal = AbortSignal.any([signal, ...(child ? [] : [options.turnSignal ?? signal]), abort.signal])
    const actor = binding(child)
    if (child) activations.bind(root, id, abort)
    let close = async (): Promise<void> => {}
    const done = (async (): Promise<void> => {
      const runId = randomUUID()
      if (child) resources.jobs?.attachOwner(projectPiActor(current(), actor).agent.sessionId)
      const actorAdmit = async (): Promise<void> => {
        await admit()
        const latest = current()
        const value = projectPiActor(latest, actor)
        if (runSignal.aborted || value.phase !== 'running' || (child && browserAutomationPaused(resources.scope, task, child.id))) throw new Error('Actor admission refused')
      }
      const broker = createPiBroker({
        resources,
        task: root,
        signal: runSignal,
        admit: actorAdmit,
        childId: child?.id,
        closeBrowser: options.closeBrowser ? () => options.closeBrowser!(root, child?.id) : undefined,
        browserFactory: options.browser ? (signal) => options.browser!(current(), child?.id, signal) : undefined,
        evaluation: { ...options.evaluation, runId },
      })
      if (!child) mainBroker = broker
      close = async (): Promise<void> => {
        await resources.ptc?.invalidate({ sessionId: projectPiActor(current(), actor).agent.sessionId })
        if (child) await resources.jobs?.disposeOwner(projectPiActor(current(), actor).agent.sessionId)
        await broker.close(true)
        const sessionId = projectPiActor(current(), actor).agent.sessionId
        options.releasePiAgent?.(sessionId)
        resources.workspace?.releaseSession(sessionId)
      }
      try {
        await actorAdmit()
        await broker.prepare()
        const value = projectPiActor(current(), actor)
        if (settleOnly || (value.agent.draft && value.agent.status === 'stopped')) await broker.handle({ kind: 'settle', failed: false })
        else
          await runPi(
            { runId, ...(child ? { childId: id } : {}), taskId: task.taskId, version: task.version, attempt: child?.attempt ?? task.attempt, mode: value.agent.mode },
            broker.handle,
            runSignal,
          )
      } catch {
        if (!child && !runSignal.aborted && resources.conversations) {
          const session = resources.conversations.find(task.taskId)
          if (session) goalHost(resources.conversations).disarm(session.id)
        }
        await resources.updateTask(task.taskId, (saved) => {
          if (saved.version !== task.version || saved.attempt !== task.attempt || (child && saved.children.find((row) => row.id === child.id)?.attempt !== child.attempt)) return saved
          const value = projectPiActor(saved, actor)
          if (value.phase !== 'running') return saved
          return applyPiActorChange(saved, actor, { ...value, phase: runSignal.aborted ? 'paused' : 'requires_review', agent: { ...value.agent, status: 'stopped' } }, 0)
        })
      } finally {
        await broker.close()
        piExporter?.send(resources.readTask(task.taskId), runId)
      }
    })().finally(async () => {
      try {
        if (child) {
          const settled = resources.readTask(task.taskId).children.find((row) => row.id === id)
          if (!signal.aborted && runSignal.aborted && settled?.work?.subagent && !settled.work.disposed && settled.work.agent.execution?.outcome === 'aborted') {
            await resources.updateTask(task.taskId, (saved) => ({
              ...saved,
              children: saved.children.map((row) => {
                if (row.id !== id || row.attempt !== child.attempt || row.work?.disposed || row.work?.agent.execution?.outcome !== 'aborted') return row
                const waiting = activations.awaitingChildren(saved, id) || row.work.agent.pendingInputs.length > 0
                return {
                  ...row,
                  phase: hasUnknownPiEffects(saved, id) ? 'requires_review' : waiting ? 'running' : 'cancelled',
                  work: { ...row.work, agent: { ...row.work.agent, status: waiting ? 'waiting_children' : 'stopped' } },
                }
              }),
            }))
          }
          const latest = resources.readTask(task.taskId).children.find((row) => row.id === id)
          if (
            !signal.aborted &&
            !latest?.work?.disposed &&
            !activations.isClosing(task, id) &&
            (((latest?.phase === 'running' || (latest?.work?.subagent && latest.phase === 'requires_review' && activations.awaitingChildren(current(), id))) &&
              latest.work?.agent.status === 'waiting_children') ||
              (latest?.phase === 'waiting' && latest.work?.agent.status === 'waiting_human'))
          )
            activations.park(task, id, close)
          else {
            await close()
            activations.release(task, id)
          }
        } else {
          const latest = current()
          activations.attach(latest, (): void => {
            options.releasePiAgent?.(latest.agent!.sessionId)
            resources.workspace?.releaseSession(latest.agent!.sessionId)
          })
        }
      } finally {
        running.delete(id)
        notify()
      }
    })
    running.set(id, { abort, done })
    if (child) activations.track(root, id, done)
  }

  /** Consume each direct-parent result once; source pins are merged before the next model request. */
  const join = async (root: TaskState, child?: ChildState): Promise<boolean> => {
    const actor = binding(child)
    const value = projectPiActor(root, actor)
    const batch = value.delegation?.batches.find(
      (batch) => !batch.join && (!batch.children.length || batch.children.some((id) => !batch.delivered?.includes(id) && root.children.some((row) => row.id === id && terminal(row)))),
    )
    if (!batch) return false
    const children = root.children.filter((row) => batch.children.includes(row.id) && !batch.delivered?.includes(row.id) && terminal(row))
    const inbox = !child && resources.taskControl && resources.conversations.find(task.taskId)
    for (const item of children.filter((row) => row.phase === 'completed')) {
      if (!item.work?.agent.draft || !resources.readArtifact(task.projectId, item.work.agent.draft).trim()) throw new Error('Successful child has no reply')
      verifyPiInputs(resources.registry, root, item.work.agent, resources.projectSnapshot(task.projectId))
    }
    if (inbox) {
      for (const item of children) {
        const id = createHash('sha256').update(`${task.taskId}/${task.version}/${batch.key}/${item.id}/${item.attempt}`).digest('hex')
        await resources.taskControl!.send(inbox.id, {
          id,
          requestId: id,
          source: { kind: 'child', id: item.id },
          content: [
            {
              kind: 'text',
              text: JSON.stringify({ event: 'children_joined', children: [{ id: item.id, attempt: item.attempt, role: item.work!.role, phase: item.phase, summary: item.work!.summary }] }),
            },
          ],
          ...inboxDelivery('steer'),
        })
      }
    }
    await resources.updateTask(task.taskId, (saved) => {
      if (
        (child && saved.children.find((row) => row.id === child.id)?.attempt !== child.attempt) ||
        children.some((old) => !saved.children.some((live) => live.id === old.id && live.attempt === old.attempt && live.phase === old.phase))
      )
        return saved
      const parent = projectPiActor(saved, actor)
      const present = parent.delegation!.batches.find((row) => row.key === batch.key)!
      if (present.join) return saved
      const delivered = [...(present.delivered ?? []), ...children.map((row) => row.id)]
      const complete = batch.children.every((id) => delivered.includes(id))
      const successful = saved.children.filter((row) => children.some((child) => child.id === row.id) && row.phase === 'completed')
      const content = (rows: ChildState[]): string =>
        JSON.stringify({
          event: 'children_joined',
          children: rows.map((row) => ({ id: row.id, attempt: row.attempt, role: row.work!.role, phase: row.phase, summary: row.work!.summary })),
          rejected: batch.rejections ?? [],
        })
      const payload = blob(content(children))
      const joinedPayload = complete && children.length !== batch.children.length ? blob(content(saved.children.filter((row) => batch.children.includes(row.id)))) : payload
      const pendingInputs = children.length && !inbox ? [...parent.agent.pendingInputs, payload] : parent.agent.pendingInputs
      return applyPiActorChange(
        saved,
        actor,
        {
          ...parent,
          phase: !inbox && parent.phase === 'completed' ? 'running' : parent.phase,
          delegation: {
            ...parent.delegation!,
            step: parent.delegation!.step + 1,
            batches: parent.delegation!.batches.map((row) =>
              row.key === batch.key ? { ...row, delivered, join: complete ? { id: randomUUID(), payload: joinedPayload, consumed: true } : null } : row,
            ),
          },
          agent: {
            ...parent.agent,
            inputs: mergeDependencies(parent.agent.inputs ?? emptyDependencies(), ...successful.map((row) => row.work!.agent.inputs ?? { ...emptyDependencies(), complete: false })),
            sources: [...new Set([...parent.agent.sources, ...successful.flatMap((row) => row.work!.agent.sources)])],
            pendingInputs,
            status: parent.agent.status === 'waiting_children' || (!inbox && parent.phase === 'completed') ? 'idle' : parent.agent.status,
          },
        },
        0,
      )
    })
    return true
  }

  /** Later child turns are new messages; an earlier batch join is immutable. */
  const deliverFollowup = async (root: TaskState): Promise<boolean> => {
    const child = root.children.find((row) => !row.work?.subagent && terminal(row) && row.work?.inputs?.some((input) => !row.work!.repliedInputs?.includes(input.messageId)))
    if (!child?.work) return false
    const inputs = child.work.inputs!.filter((input) => !child.work!.repliedInputs?.includes(input.messageId))
    const parent = child.work.parentId === root.taskId ? undefined : root.children.find((row) => row.id === child.work!.parentId)
    if (!activations.parentAvailable(root, child.work.parentId)) return false
    const payload = blob(
      JSON.stringify({
        event: 'children_joined',
        messageIds: inputs.map((input) => input.messageId),
        children: [{ id: child.id, attempt: child.attempt, role: child.work.role, phase: child.phase, summary: child.work.summary }],
      }),
    )
    const inbox = !parent && resources.taskControl && resources.conversations.find(task.taskId)
    if (inbox) {
      for (const input of inputs) {
        const id = createHash('sha256').update(`${task.taskId}/${child.id}/${child.attempt}/${input.messageId}`).digest('hex')
        await resources.taskControl!.send(inbox.id, {
          id,
          requestId: id,
          source: { kind: 'child', id: child.id },
          content: [{ kind: 'text', text: resources.readArtifact(task.projectId, payload) }],
          ...inboxDelivery('steer'),
        })
      }
    }
    await resources.updateTask(task.taskId, (saved) => {
      const value = projectPiActor(saved, binding(parent))
      const updated = inbox
        ? saved
        : applyPiActorChange(
            saved,
            binding(parent),
            {
              ...value,
              phase: 'running',
              agent: {
                ...value.agent,
                pendingInputs: [...value.agent.pendingInputs, payload],
                status: ['stopped', 'waiting_children'].includes(value.agent.status) ? 'idle' : value.agent.status,
                draft: ['stopped', 'waiting_children'].includes(value.agent.status) ? null : value.agent.draft,
              },
            },
            0,
          )
      return {
        ...updated,
        children: updated.children.map((row) =>
          row.id === child.id ? { ...row, work: { ...row.work!, repliedInputs: [...(row.work!.repliedInputs ?? []), ...inputs.map((input) => input.messageId)] } } : row,
        ),
      }
    })
    return true
  }

  try {
    await admit()
    for (;;) {
      changed = Promise.withResolvers<void>()
      let root = current()
      if (signal.aborted) {
        for (const active of running.values()) active.abort.abort()
        await Promise.allSettled([...running.values()].map((active) => active.done))
        return
      }
      if (!turnIdleReported && !running.has(root.taskId) && (options.turnSignal?.aborted || terminal(root))) {
        // A finite Pi activation may already be parked while this Turn awaits its children.
        if (options.turnSignal?.aborted) await mainBroker?.close()
        turnIdleReported = true
        options.onTurnIdle?.()
      }
      while (await join(root)) root = current()
      while (await subagentHost(resources).settle(root)) root = current()
      while (await deliverFollowup(root)) root = current()
      for (const child of root.children.filter((row) => !!row.work?.delegation)) while (await join(current(), child)) root = current()
      let finalized = false
      for (const child of root.children.filter(
        (row) =>
          row.work?.subagent &&
          !row.work.disposed &&
          activations.has(root, row.id) &&
          !activations.isClosing(root, row.id) &&
          (row.phase === 'cancelled' || (['running', 'requires_review'].includes(row.phase) && row.work.agent.status === 'waiting_children' && row.work.agent.execution?.outcome === 'aborted')),
      )) {
        if (running.has(child.id) || (!hasUnknownPiEffects(root, child.id) && child.work!.agent.pendingInputs.length) || activations.awaitingChildren(root, child.id)) continue
        let claimed = false
        await resources.updateTask(task.taskId, (saved) => ({
          ...saved,
          children: saved.children.map((row) => {
            if (
              row.id !== child.id ||
              row.attempt !== child.attempt ||
              !['running', 'requires_review', 'cancelled'].includes(row.phase) ||
              !row.work ||
              row.work.disposed ||
              (row.phase !== 'cancelled' && (row.work?.agent.status !== 'waiting_children' || row.work.agent.execution?.outcome !== 'aborted')) ||
              (!hasUnknownPiEffects(saved, row.id) && row.work.agent.pendingInputs.length) ||
              activations.awaitingChildren(saved, row.id)
            )
              return row
            claimed = activations.claimClose(saved, row.id, row.attempt)
            return claimed ? { ...row, phase: hasUnknownPiEffects(saved, row.id) ? 'requires_review' : 'cancelled', work: { ...row.work, agent: { ...row.work.agent, status: 'stopped' } } } : row
          }),
        }))
        if (claimed) {
          await activations.finishClose(task, child.id, child.attempt)
          finalized = true
        }
        root = current()
      }
      if (finalized) continue
      if (!options.turnSignal?.aborted && root.phase === 'running' && !running.has(root.taskId) && ['idle', 'running'].includes(root.agent!.status)) start(root)
      let refused = false
      for (const child of root.children.filter((row) => !!row.work && !terminal(row))) {
        if (running.has(child.id) || child.work!.agent.status === 'waiting_human' || activations.isClosing(root, child.id)) continue
        const parked = child.work!.agent.status === 'waiting_children'
        if (parked && (child.phase !== 'running' || !child.work!.subagent || !activations.has(root, child.id) || activations.awaitingChildren(root, child.id))) continue
        if (!['ready', 'running'].includes(child.phase)) continue
        // Controlled comparisons may serialize the same plan without changing production admission.
        if (options.evaluation?.concurrency && [...running.keys()].filter((id) => id !== root.taskId).length >= options.evaluation.concurrency) continue
        if (child.work!.dependencies.some((id) => root.children.some((row) => row.id === id && !terminal(row)))) continue
        const failedDependency = child.work!.dependencies.some((id) => root.children.some((row) => row.id === id && row.phase !== 'completed'))
        const started = await activations.admit(root, async (reserve) => {
          const resident = activations.has(root, child.id)
          const rejection = failedDependency
            ? 'DEPENDENCY_NOT_ADMITTED'
            : !resident && child.work!.depth > settings().maxDepth
              ? 'DEPTH_LIMIT_REACHED'
              : !resident && !reserve(child.id, child.work!.parentId, child.attempt, settings().maxActiveSubagents)
                ? 'ACTIVATION_LIMIT_REACHED'
                : null
          const state = await resources.updateTask(task.taskId, (saved) => {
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
                    blob(
                      `${resources.readArtifact(task.projectId, value.work!.agent.prompt)}\nDependency results: ${JSON.stringify(dependencies.map((row) => ({ id: row.id, summary: row.work!.summary })))}`,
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
          })
          return { state, accepted: rejection ? [] : [child.id] }
        })
        if (started.children.find((row) => row.id === child.id)!.phase === 'cancelled') {
          refused = true
          continue
        }
        start(
          started,
          started.children.find((row) => row.id === child.id),
          parked && !child.work!.agent.pendingInputs.length,
        )
      }
      if (refused) continue
      if (!running.size) {
        const latest = current()
        if (latest.phase === 'running' && latest.agent?.status === 'waiting_children') {
          const phase = latest.children.some((row) => row.phase === 'waiting' && row.work?.agent.status === 'waiting_human') ? 'waiting' : 'paused'
          await resources.updateTask(task.taskId, (saved) => ({ ...saved, phase }))
        }
        return
      }
      await Promise.race([changed.promise, ...[...running.values()].map((active) => active.done)])
    }
  } finally {
    unsubscribe()
    options.turnSignal?.removeEventListener('abort', notify)
    for (const active of running.values()) active.abort.abort()
    await Promise.allSettled([...running.values()].map((active) => active.done))
    if (signal.aborted) await activations.dispose(task)
  }
}
