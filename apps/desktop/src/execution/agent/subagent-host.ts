import { initialAgentState, childAttempt } from './pi-actor.ts'
import { randomUUID } from 'node:crypto'
import { sameModelRoute } from '../../models/model-route-snapshot.ts'
import { Compile } from 'typebox/compile'
import type { TSchema } from 'typebox'
import {
  canonicalJson,
  defaultExecutionSettings,
  inboxDelivery,
  parseDto,
  snapshotJsonValue,
  SubagentStartSchema,
  SubagentSendSchema,
  type BlobRef,
  type ChildState,
  type SubagentStart,
  type SubagentSend,
  type SubagentResult,
  type SubagentSettlement,
  type TaskState,
  type TeamMessageContent,
} from '@workspace/shared'
import type { PiResources } from './pi-resources.ts'

import { actorActivations } from './actor-activations.ts'
import { initialCapabilities, verifyCapabilities } from './pi-capabilities.ts'
import { captureInputs } from './input-dependencies.ts'
import { committedPiTranscript, hasUnknownPiEffects, pendingPiCalls, restorePiTranscript } from './pi-recovery.ts'
import { operationApprovals } from '../../approvals/operation-approvals.ts'
import { verifyPiInputs } from './pi-verifier.ts'
import { readSubagentResult, subagentSettlementText } from './subagent-settlements.ts'
import { StorageRecoveryError } from '../../storage/local-error.ts'

type Resources = Pick<
  PiResources,
  | 'registry'
  | 'trustedSkills'
  | 'conversations'
  | 'executionSettings'
  | 'findTask'
  | 'models'
  | 'projectSnapshot'
  | 'ptc'
  | 'readArtifact'
  | 'readTask'
  | 'readTaskVersion'
  | 'scope'
  | 'taskControl'
  | 'updateTask'
  | 'workspace'
  | 'writeArtifact'
>

export interface SubagentParent {
  taskId: string
  id: string
  sessionId: string
}
export interface SubagentReceipt {
  childId: string
  attempt: number
  activationId: string
}
interface ManagedChild {
  task: TaskState
  parent: SubagentParent
  child: ChildState
}
export interface SubagentHost {
  start: (parent: SubagentParent, input: SubagentStart, mode?: 'spawn' | 'fork', signal?: AbortSignal, requestId?: string, childId?: string) => Promise<SubagentReceipt>
  relayTeam: (parent: SubagentParent, childId: string | undefined, content: TeamMessageContent, signal?: AbortSignal, requestId?: string) => Promise<void>
  send: (parent: SubagentParent, input: SubagentSend, signal?: AbortSignal, requestId?: string) => Promise<SubagentReceipt>
  inspect: (parent: SubagentParent, childId?: string) => { childId: string; attempt: number; phase: string; resident: boolean; mode: 'spawn' | 'fork'; title: string }[]
  wait: (parent: SubagentParent, childIds: string[], signal?: AbortSignal, timeoutMs?: number) => Promise<SubagentResult[]>
  waitForChildren: (parent: SubagentParent, signal?: AbortSignal) => Promise<boolean>
  interrupt: (parent: SubagentParent, childId: string) => Promise<void>
  dispose: (parent: SubagentParent, childId: string) => Promise<void>
  sendParent: (child: SubagentParent, text: string, requestId?: string) => Promise<void>
  settle: (task: TaskState) => Promise<boolean>
}

const fail: (code: string, message: string) => never = (code, message) => {
  throw new SubagentError(code, message)
}
export class SubagentError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}
export const subagentParent = (task: TaskState, childId?: string): SubagentParent => ({
  taskId: task.taskId,
  id: childId ?? task.taskId,
  sessionId: childId ? task.children.find((child) => child.id === childId)!.work!.agent.sessionId : task.agent!.sessionId,
})
const finished = (child: ChildState): boolean => ['completed', 'cancelled', 'requires_review', 'paused'].includes(child.phase)

/** A new activation retains the conversation, while sealing the previous attempt for history readers. */
export const continueSubagent = (
  child: ChildState,
  content: BlobRef,
  requestId: string,
  input: Pick<SubagentSend, 'delivery' | 'resultDelivery' | 'outputSchema'> & { settlement?: SubagentSettlement } = {},
): ChildState => {
  const work = child.work!
  const active = !finished(child)
  return {
    ...child,
    attempt: active ? child.attempt : child.attempt + 1,
    phase: active ? child.phase : 'ready',
    work: {
      ...work,
      inputs: [
        ...(work.inputs ?? []),
        {
          requestId,
          messageId: requestId,
          attempt: active ? child.attempt : child.attempt + 1,
          delivery: input.delivery ?? 'queue',
          content,
          ...(input.settlement ? { settlement: input.settlement } : {}),
        },
      ],
      ...(!active
        ? {
            activation: { id: randomUUID(), delivery: input.resultDelivery ?? work.activation!.delivery, ...(input.outputSchema ? { outputSchema: input.outputSchema } : {}) },
            attempts: [...work.attempts, childAttempt(child)],
            messageStart: work.messages.length,
            summary: '',
          }
        : {}),
      agent: {
        ...work.agent,
        ...(!active
          ? { execution: undefined, lifecycle: undefined, status: 'idle' as const, draft: null, completion: undefined }
          : work.agent.status === 'waiting_children'
            ? { status: 'idle' as const, draft: null }
            : {}),
        pendingInputs: [...work.agent.pendingInputs, content],
        notice: '',
      },
    },
  }
}

/** Validate the persisted configuration without substituting the current parent's settings. */
export const verifySubagentResume = (resources: Resources, task: TaskState, child: ChildState): void => {
  const work = child.work!
  if (actorActivations(resources.scope).isClosing(task, child.id)) fail('ACTIVATION_CLOSING', 'Child cleanup is already in progress')
  if (!work.subagent || !work.activation || work.disposed) fail('CONTINUATION_UNAVAILABLE', 'The child has no available Pi descriptor')
  if (finished(child) && (hasUnknownPiEffects(task, child.id) || task.reservations?.some((row) => row.actorId === child.id && row.status === 'reserved')))
    fail('UNKNOWN_EFFECT_REQUIRES_REVIEW', 'Unresolved child operations cannot be replayed')
  if (work.agent.mode === 'real') {
    if (!work.agent.model || !resources.models || !work.subagent.modelRoute) fail('CONFIGURATION_UNAVAILABLE', 'The saved child model is unavailable')
    try {
      if (!sameModelRoute(resources.models.resolve(work.agent.model).model, work.subagent.modelRoute)) throw new Error('Model configuration changed')
    } catch {
      fail('CONFIGURATION_UNAVAILABLE', 'The saved child model configuration is unavailable or changed')
    }
  }
  const project = resources.projectSnapshot(task.projectId)
  if (!project || (work.agent.mode === 'real' && (!project.permissions.modelSend || !work.subagent.authorization.modelSend))) fail('PERMISSION_REVOKED', 'Child model permission is unavailable')
  verifyPiInputs(resources.registry, task, work.agent, project)
  if (!work.agent.capabilities) fail('CONFIGURATION_UNAVAILABLE', 'The saved child tool composition is unavailable')
  verifyCapabilities(work.agent.capabilities, 'agent', project.permissions.fileAccess && work.subagent.authorization.fileAccess, resources.trustedSkills, false, resources.registry)
}

/** Local Pi service shared by Native tools and Host callers; no Workflow/Team scheduler is embedded here. */
export const createSubagentHost = (resources: Resources): SubagentHost => {
  const actors = actorActivations(resources.scope)
  const settings = (): ReturnType<typeof defaultExecutionSettings> => resources.executionSettings().settings
  const blob = (task: TaskState, text: string): BlobRef => resources.writeArtifact({ ...resources.scope, projectId: task.projectId }, Buffer.from(text))
  const owner = (parent: SubagentParent): TaskState => {
    const task = resources.readTask(parent.taskId)
    const child = task.children.find((child) => child.id === parent.id)
    const agent = parent.id === task.taskId ? task.agent : child?.work?.agent
    if (child?.work?.disposed || (resources.taskControl && !resources.taskControl.confirmed()) || agent?.sessionId !== parent.sessionId || !actors.parentAvailable(task, parent.id))
      fail('PARENT_UNAVAILABLE', 'The exact parent is no longer resident')
    return task
  }
  const direct = (task: TaskState, parent: SubagentParent, childId: string): ChildState => {
    const child = task.children.find((row) => row.id === childId && row.version === task.version && row.work?.parentId === parent.id && row.work.subagent?.parentSessionId === parent.sessionId)
    return child ?? fail('CHILD_UNAVAILABLE', 'Child is not a direct member of this parent')
  }
  /** Root Turns share one Session catalog; child records stay in their original task journal. */
  const members = (parent: SubagentParent): ManagedChild[] => {
    const task = owner(parent)
    const session = parent.id === task.taskId ? resources.conversations.find(task.taskId) : undefined
    const ids = session ? [...new Set([task.taskId, session.rootTaskId, ...session.turns.flatMap((turn) => (turn.taskId ? [turn.taskId] : []))])] : [task.taskId]
    return ids.flatMap((id): ManagedChild[] => {
      const saved = id === task.taskId ? task : resources.findTask(id)
      if (!saved || saved.projectId !== task.projectId || saved.owner_device_id !== task.owner_device_id || (session && saved.conversation?.id !== parent.sessionId)) return []
      const address = parent.id === task.taskId ? { ...parent, taskId: saved.taskId, id: saved.taskId } : parent
      return saved.children
        .filter((child) => child.version === saved.version && child.work?.subagent?.parentSessionId === parent.sessionId && child.work.parentId === address.id)
        .map((child) => ({ task: saved, parent: address, child }))
    })
  }
  const member = (rows: ManagedChild[], childId: string): ManagedChild =>
    rows.find((row) => row.child.id === childId) ?? fail('CHILD_UNAVAILABLE', 'Child is not a direct member of this parent Session')
  const schema = (value: SubagentStart['outputSchema']): void => {
    if (!value) return
    if (JSON.stringify(value).length > 32768) fail('INVALID_OUTPUT_SCHEMA', 'Output schema exceeds 32 KiB')
    try {
      Compile(value as TSchema)
    } catch {
      fail('INVALID_OUTPUT_SCHEMA', 'Output schema cannot be compiled')
    }
  }
  const receipt = (child: ChildState): SubagentReceipt => ({ childId: child.id, attempt: child.attempt, activationId: child.work!.activation!.id })
  const change = (signal?: AbortSignal, timeoutMs = 30000): Promise<void> =>
    new Promise((resolve, reject) => {
      const cleanup = (): void => {
        clearTimeout(timer)
        unsubscribe()
        signal?.removeEventListener('abort', abort)
      }
      const finish = (): void => {
        cleanup()
        resolve()
      }
      const abort = (): void => {
        cleanup()
        reject(signal?.reason ?? new Error('Aborted'))
      }
      const unsubscribe = actors.subscribe(finish)
      const timer = setTimeout(finish, timeoutMs)
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) abort()
    })
  const deliver = async (task: TaskState, child: ChildState, text: string, requestId: string, settlement?: SubagentSettlement, team?: TeamMessageContent): Promise<void> => {
    const work = child.work!
    const parent = { taskId: task.taskId, id: work.parentId, sessionId: work.subagent!.parentSessionId }
    owner(parent)
    if (parent.id === task.taskId) {
      const conversation = resources.conversations.find(task.taskId)
      if (!conversation || conversation.id !== parent.sessionId || !resources.taskControl?.confirmed()) fail('PARENT_UNAVAILABLE', 'Parent delivery requires its live Host')
      const head = resources.readTask(conversation.latestTaskId)
      const accepted = settlement ? conversation.turns.find((row) => row.requestId === requestId) : undefined
      if (accepted) {
        if (
          accepted.source.kind !== 'child' ||
          accepted.source.id !== child.id ||
          canonicalJson(accepted.source.settlement ?? null) !== canonicalJson(settlement) ||
          canonicalJson(accepted.content) !== canonicalJson([{ kind: 'text', text }])
        )
          fail('INPUT_IDENTITY_REUSED', 'Settlement input identity was reused')
        return
      }
      const running = head.phase === 'running' && !head.agent?.execution?.outcome && head.agent?.execution?.status !== 'stopping'
      const send = team ? resources.taskControl!.sendTeam : resources.taskControl!.send
      await send(conversation.id, {
        id: requestId,
        requestId,
        source: team ? { kind: 'team', id: child.id } : { kind: 'child', id: child.id, ...(settlement ? { settlement } : {}) },
        content: team ? team.map((part) => ({ kind: 'text', text: part.text })) : [{ kind: 'text', text }],
        ...inboxDelivery(running ? 'steer' : 'followup'),
      })
      return
    }
    const target = task.children.find((row) => row.id === parent.id)!
    await enqueue(subagentParent(task, target.work!.parentId === task.taskId ? undefined : target.work!.parentId), { childId: parent.id, text, delivery: 'steer' }, undefined, requestId, settlement)
  }
  const enqueue = async (address: SubagentParent, input: SubagentSend, signal: AbortSignal | undefined, requestId: string, settlement?: SubagentSettlement): Promise<SubagentReceipt> => {
    const { task, parent, child } = member(members(address), input.childId)
    const accepted = child.work!.inputs?.find((row) => row.requestId === requestId)
    if (accepted) {
      if (resources.readArtifact(task.projectId, accepted.content) !== input.text || canonicalJson(accepted.settlement ?? null) !== canonicalJson(settlement ?? null))
        fail('INPUT_IDENTITY_REUSED', 'Child input identity was reused')
      return receipt(child)
    }
    if (!finished(child) && (input.outputSchema || (input.resultDelivery && input.resultDelivery !== child.work!.activation!.delivery)))
      fail('ACTIVATION_BUSY', 'A running activation already owns its output schema and result delivery')
    if (finished(child)) await actors.drain(task, child.id)
    schema(input.outputSchema)
    if (settlement) subagentSettlementText(resources, task, settlement, child.id)
    const latest = owner(parent)
    const current = direct(latest, parent, child.id)
    if (current.attempt !== child.attempt) fail('ACTIVATION_CHANGED', 'Child activation changed during cleanup')
    verifySubagentResume(resources, latest, current)
    const resident = actors.has(task, child.id)
    if (!resident && child.work!.depth > settings().maxDepth) fail('DEPTH_LIMIT_REACHED', 'Cold resume exceeds the configured depth')
    const attempt = finished(child) ? child.attempt + 1 : child.attempt
    if (!resident && !actors.reserve(task, child.id, parent.id, attempt, settings().maxActiveSubagents)) fail('ACTIVATION_LIMIT_REACHED', 'Cold resume capacity reached; no message was queued')
    let applied = false
    try {
      const content = blob(task, input.text)
      const saved = await resources.updateTask(task.taskId, (saved) => {
        signal?.throwIfAborted()
        owner(parent)
        const current = direct(saved, parent, child.id)
        const accepted = current.work!.inputs?.find((row) => row.requestId === requestId)
        if (accepted) {
          if (resources.readArtifact(task.projectId, accepted.content) !== input.text || canonicalJson(accepted.settlement ?? null) !== canonicalJson(settlement ?? null))
            fail('INPUT_IDENTITY_REUSED', 'Child input identity was reused')
          return saved
        }
        if (current.attempt !== child.attempt) fail('ACTIVATION_CHANGED', 'Child activation changed')
        if (actors.isClosing(saved, child.id)) fail('ACTIVATION_CLOSING', 'Child cleanup is already in progress')
        return { ...saved, children: saved.children.map((row) => (row.id === child.id ? continueSubagent(row, content, requestId, { ...input, settlement }) : row)) }
      })
      applied = true
      actors.reactivate(task, child.id, saved.children.find((row) => row.id === child.id)!.attempt)
      resources.taskControl?.wake()
      return receipt(saved.children.find((row) => row.id === child.id)!)
    } finally {
      if (!resident && !applied) actors.release(task, child.id)
    }
  }
  const api: SubagentHost = {
    // Only the Team host calls this after authenticating membership and validating the content budget.
    relayTeam: async (address, childId, content, signal, requestId = randomUUID()): Promise<void> => {
      signal?.throwIfAborted()
      const text = content.map((part) => part.text).join('\n')
      if (childId) {
        await enqueue(address, { childId, text, delivery: 'steer' }, signal, requestId)
        return
      }
      const task = resources.readTask(address.taskId)
      const child = task.children.find((row) => row.id === address.id && row.work?.agent.sessionId === address.sessionId)
      if (!child?.work?.subagent || child.version !== task.version || !actors.has(task, child.id)) fail('PARENT_UNAVAILABLE', 'Child sender is no longer resident')
      await deliver(task, child, text, requestId, undefined, content)
    },
    start: async (parent, raw, mode = 'spawn', signal, requestId = randomUUID(), childId = randomUUID()) => {
      const input = structuredClone(parseDto(SubagentStartSchema, snapshotJsonValue(raw)))
      const task = owner(parent)
      const old = task.children.find((child) => child.work?.startRequestId === requestId && child.work.parentId === parent.id)
      if (old) return receipt(old)
      schema(input.outputSchema)
      const parentChild = task.children.find((child) => child.id === parent.id)
      const parentAgent = parentChild?.work?.agent ?? task.agent!
      const depth = (parentChild?.work?.depth ?? 0) + 1
      if (depth > settings().maxDepth) fail('DEPTH_LIMIT_REACHED', 'Subagent depth limit reached')
      const project = resources.projectSnapshot(task.projectId)!
      const inherited = parentChild?.work?.subagent?.authorization ?? task.authorization ?? project.permissions
      const authorization = {
        fileAccess: inherited.fileAccess && project.permissions.fileAccess,
        modelSend: inherited.modelSend && project.permissions.modelSend,
        browserAccess: inherited.browserAccess && project.permissions.browserAccess,
      }
      const parentPolicy = operationApprovals(resources).policy(task.taskId, parent.sessionId)
      const preset = parentPolicy?.preset ?? parentChild?.work?.subagent?.preset ?? settings().permissionPreset ?? 'workspace-write'
      const model = structuredClone(input.model ?? parentAgent.model)
      const modelRoute = parentAgent.mode === 'real' ? resources.models?.resolve(model).model : undefined
      if (parentAgent.mode === 'real' && (!model || !modelRoute || !authorization.modelSend)) fail('CONFIGURATION_UNAVAILABLE', 'A permitted explicit model configuration is required')
      const capabilities = initialCapabilities('agent', authorization.fileAccess, resources.trustedSkills, false, resources.registry)
      // Nested delegation must use this Host so descendants retain the captured authority.
      capabilities.tools = capabilities.tools.filter((tool) => tool.name !== 'delegate_batch')
      capabilities.enabled = capabilities.enabled.filter((name) => name !== 'delegate_batch')
      const cwd = resources.workspace?.cwd(task.projectId, task.taskId, parent.sessionId)
      const grantIds = project.grants.filter((grant) => grant.active && (!parentChild?.work?.subagent || parentChild.work.subagent.grantIds.includes(grant.id))).map((grant) => grant.id)
      const id = childId
      signal?.throwIfAborted()
      if (!actors.reserve(task, id, parent.id, 1, settings().maxActiveSubagents)) fail('ACTIVATION_LIMIT_REACHED', 'Active subagent capacity reached; no start was queued')
      let published = false
      try {
        const seed = mode === 'fork' ? committedPiTranscript(restorePiTranscript(parentAgent, parentChild?.work?.messages ?? task.messages, (ref) => resources.readArtifact(task.projectId, ref))) : []
        // The fork tool itself is still pending in the parent's log; inherit only paired exchanges.
        const pending = new Set(pendingPiCalls(seed).map((call) => call.id))
        const boundary = seed.findIndex((message) => message.role === 'assistant' && message.content.some((part) => part.type === 'toolCall' && pending.has(part.id)))
        const agent = initialAgentState({
          mode: parentAgent.mode,
          ...(model ? { model } : {}),
          sessionId: id,
          inputIds: [...parentAgent.inputIds],
          prompt: blob(task, input.prompt),
          capabilities,
          context: seed.length ? [blob(task, JSON.stringify(boundary < 0 ? seed : seed.slice(0, boundary)))] : [],
          contextVersion: 0,
          ...(mode === 'fork' ? { contextResources: parentAgent.contextResources } : {}),
        })
        const child: ChildState = {
          id,
          version: task.version,
          attempt: 1,
          phase: 'ready',
          work: {
            subagent: {
              runtime: 'pi',
              mode,
              parentSessionId: parent.sessionId,
              authorization,
              preset,
              grantIds,
              ...(cwd ? { cwd } : {}),
              ...(modelRoute ? { modelRoute: structuredClone(modelRoute) } : {}),
            },
            activation: { id: randomUUID(), delivery: input.delivery ?? 'parent', ...(input.outputSchema ? { outputSchema: input.outputSchema } : {}) },
            startRequestId: requestId,
            parentId: parent.id,
            parentAttempt: parentChild?.attempt ?? task.attempt,
            depth,
            role: 'agent',
            goal: input.prompt.slice(0, 2000),
            expectedOutput: '',
            necessity: '',
            required: false,
            dependencies: [],
            tools: capabilities.enabled,
            agent: { ...agent, inputs: captureInputs({ ...task, agent }, project, agent.inputIds) },
            messages: [],
            messageStart: 0,
            summary: '',
            automaticRetries: 0,
            attempts: [],
          },
        }
        await resources.updateTask(task.taskId, (saved) => {
          signal?.throwIfAborted()
          owner(parent)
          if (saved.version !== task.version || saved.attempt !== task.attempt) fail('PARENT_UNAVAILABLE', 'Parent identity changed during creation')
          return { ...saved, children: [...saved.children, child] }
        })
        published = true
        resources.taskControl?.wake()
        return receipt(child)
      } finally {
        actors.settleAdmission(task, [id], published)
      }
    },
    send: (address, raw, signal, requestId = randomUUID()) => enqueue(address, structuredClone(parseDto(SubagentSendSchema, snapshotJsonValue(raw))), signal, requestId),
    inspect: (parent, childId) => {
      const rows = members(parent)
      const children = childId ? [member(rows, childId)] : rows
      return children.map(({ task, child }) => ({
        childId: child.id,
        attempt: child.attempt,
        phase: child.phase,
        resident: actors.has(task, child.id),
        mode: child.work!.subagent!.mode,
        title: child.work!.goal,
      }))
    },
    wait: async (parent, childIds, signal, timeoutMs = 30000) => {
      const until = Date.now() + timeoutMs
      const initial = members(parent)
      const targets = childIds.map((id) => ({ id, attempt: member(initial, id).child.attempt }))
      for (;;) {
        signal?.throwIfAborted()
        const rows = members(parent)
        const children = targets.map(({ id, attempt }) => {
          const value = member(rows, id)
          if (value.child.attempt !== attempt) fail('ACTIVATION_CHANGED', 'The awaited activation was replaced')
          return value
        })
        const settled = children.filter(
          ({ task, child }) => finished(child) && !actors.has(task, child.id) && (child.work!.activation!.delivery === 'caller' || !!child.work!.activation!.notification),
        )
        if (settled.length === children.length || Date.now() >= until) return settled.map(({ task, child }) => readSubagentResult(resources, task, child))
        await change(signal, Math.min(30000, until - Date.now()))
      }
    },
    waitForChildren: async (parent, signal) => {
      let joined = false
      signal?.throwIfAborted()
      while (parent.id === parent.taskId ? actors.count(owner(parent)) : actors.owned(owner(parent), parent.id).length) {
        joined = true
        await change(signal)
      }
      return joined
    },
    interrupt: async (parent, childId) => {
      const { task } = member(members(parent), childId)
      await resources.updateTask(task.taskId, (saved) => actors.interrupt(saved, childId))
      actors.notify()
    },
    dispose: async (parent, childId) => {
      const { task } = member(members(parent), childId)
      const ids = new Set([childId])
      const descendants = (id: string): void =>
        task.children
          .filter((row) => row.work?.parentId === id)
          .forEach((row) => {
            ids.add(row.id)
            descendants(row.id)
          })
      descendants(childId)
      await resources.updateTask(task.taskId, (saved) => ({
        ...saved,
        children: saved.children.map((child) => (ids.has(child.id) ? { ...child, phase: finished(child) ? child.phase : 'cancelled', work: { ...child.work!, disposed: true } } : child)),
      }))
      await actors.disposeChild(task, childId)
      actors.notify()
    },
    sendParent: async (address, text, requestId = randomUUID()) => {
      const task = resources.readTask(address.taskId)
      const child = task.children.find((row) => row.id === address.id && row.work?.agent.sessionId === address.sessionId)
      if (!child?.work?.subagent || child.version !== task.version || !actors.has(task, child.id)) fail('PARENT_UNAVAILABLE', 'Child sender is no longer resident')
      await deliver(task, child, text, requestId)
    },
    settle: async (task) => {
      const pending = task.children.flatMap((child) => {
        const work = child.work
        if (!work?.subagent) return []
        return [
          ...work.attempts.flatMap((prior) => (prior.activation && !prior.activation.notification ? [{ child, activation: prior.activation, attempt: prior.attempt, phase: prior.phase }] : [])),
          ...(work.activation && !work.activation.notification && finished(child) && !actors.has(task, child.id)
            ? [{ child, activation: work.activation, attempt: child.attempt, phase: child.phase }]
            : []),
        ]
      })[0]
      if (!pending) return false
      const { child, activation, attempt, phase } = pending
      let notification: 'delivered' | 'parent-unavailable' | 'failed' = 'delivered'
      if (activation.delivery === 'parent') {
        const settlement: SubagentSettlement = { taskId: task.taskId, taskVersion: task.version, childId: child.id, attempt, activationId: activation.id }
        try {
          await deliver(task, child, JSON.stringify({ event: 'subagent_settled', phase, settlement }), activation.id, settlement)
        } catch (error: unknown) {
          if (error instanceof StorageRecoveryError) throw error
          notification = error instanceof SubagentError && error.code === 'PARENT_UNAVAILABLE' ? 'parent-unavailable' : 'failed'
          console.warn(`Subagent ${child.id}/${activation.id} settlement notification ${notification}`, error)
        }
      }
      await resources.updateTask(task.taskId, (saved) => ({
        ...saved,
        children: saved.children.map((row) =>
          row.id === child.id && row.work
            ? {
                ...row,
                work: {
                  ...row.work,
                  ...(row.work.activation?.id === activation.id ? { activation: { ...row.work.activation, notification } } : {}),
                  attempts: row.work.attempts.map((prior) => (prior.activation?.id === activation.id ? { ...prior, activation: { ...prior.activation, notification } } : prior)),
                },
              }
            : row,
        ),
      }))
      actors.notify()
      return true
    },
  }
  return api
}
const hosts = new WeakMap<PiResources['scope'], SubagentHost>()
export const subagentHost = (resources: Resources): SubagentHost => {
  const existing = hosts.get(resources.scope)
  if (existing) return existing
  const host = createSubagentHost(resources)
  hosts.set(resources.scope, host)
  return host
}
