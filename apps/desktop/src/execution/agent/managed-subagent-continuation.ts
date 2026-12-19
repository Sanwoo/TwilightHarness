import { type BlobRef, canonicalJson } from '@workspace/shared/common'
import { type ChildState, type SubagentSend, type SubagentSettlement, type TaskAck, type TaskCommand, type TaskState, subagentAttemptFinished } from '@workspace/shared/tasks'
import { randomUUID } from 'node:crypto'
import type { TSchema } from 'typebox'
import { Compile } from 'typebox/compile'
import { sameModelRoute } from '../models/model-route-snapshot.ts'
import { actorActivations } from './actor-activations.ts'
import { childAttempt } from './pi-actor.ts'
import { verifyCapabilities } from './pi-capabilities.ts'
import { hasUnknownPiEffects } from './pi-recovery.ts'
import type { PiResources } from './pi-resources.ts'
import { verifyPiInputs } from './pi-verifier.ts'
import { subagentSettlementText } from './subagent-settlements.ts'

type Resources = Pick<
  PiResources,
  'scope' | 'registry' | 'trustedSkills' | 'models' | 'projectSnapshot' | 'executionSettings' | 'readTask' | 'readTaskVersion' | 'readArtifact' | 'writeArtifact' | 'updateTask' | 'taskControl'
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

interface HostContinuation {
  target: { task: TaskState; parent: SubagentParent; child: ChildState }
  input: SubagentSend
  requestId: string
  signal?: AbortSignal | undefined
  settlement?: SubagentSettlement | undefined
  readParent: (parent: SubagentParent) => TaskState
}
interface CommandContinuation {
  task: TaskState
  action: Extract<TaskCommand['action'], { kind: 'continue_child' }>
  // Both functions may run against a newer saved state; neither may publish one-time effects.
  reason: (saved: TaskState) => TaskAck['reason']
  apply: (saved: TaskState, decision: { rejected: TaskAck['reason']; message: BlobRef | null }) => TaskState
}

export class SubagentError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export const sendSubagentContinuation = async (resources: Resources, request: HostContinuation): Promise<SubagentReceipt> => {
  const actors = actorActivations(resources.scope)
  const { task, parent, child } = request.target
  const { input, requestId } = request
  const work = child.work!
  // Accepted Host inputs replay before checking the activation's current configuration.
  const accepted = work.inputs?.find((row) => row.requestId === requestId)
  if (accepted) {
    if (acceptedInputMismatch(resources, task, accepted.content, input.text, accepted.settlement, request.settlement)) fail('INPUT_IDENTITY_REUSED', 'Child input identity was reused')
    return { childId: child.id, attempt: child.attempt, activationId: work.activation!.id }
  }
  if (activationConfigurationBusy(child, work, input)) fail('ACTIVATION_BUSY', 'A running activation already owns its output schema and result delivery')
  if (work.subagent && subagentAttemptFinished(child.phase)) await actors.drain(task, child.id)
  validateSubagentOutputSchema(input.outputSchema)
  if (request.settlement) subagentSettlementText(resources, task, request.settlement, child.id)
  const latest = request.readParent(parent)
  const current = directSubagent(latest, parent, child.id)
  if (current.attempt !== child.attempt) fail('ACTIVATION_CHANGED', 'Child activation changed during cleanup')
  verifySubagentResume(resources, latest, current)
  const cold = !actors.has(task, child.id)
  if (cold && work.depth > resources.executionSettings().settings.maxDepth) fail('DEPTH_LIMIT_REACHED', 'Cold resume exceeds the configured depth')

  const saved = await actors.admit(task, async (reserve) => {
    if (cold && !reserve(child.id, work.parentId, work.subagent && subagentAttemptFinished(child.phase) ? child.attempt + 1 : child.attempt, resources.executionSettings().settings.maxActiveSubagents))
      fail('ACTIVATION_LIMIT_REACHED', 'Cold resume capacity reached; no message was queued')
    const message = resources.writeArtifact({ ...resources.scope, projectId: task.projectId }, Buffer.from(input.text))
    const state = await resources.updateTask(task.taskId, (saved): TaskState => updateHostContinuation(resources, saved, request, child, work, message))
    return { state, accepted: [child.id] }
  })
  resources.taskControl?.wake()
  const continued = saved.children.find((row) => row.id === child.id)!
  return { childId: continued.id, attempt: continued.attempt, activationId: continued.work!.activation!.id }
}

const updateHostContinuation = (resources: Resources, saved: TaskState, request: HostContinuation, child: ChildState, work: NonNullable<ChildState['work']>, message: BlobRef): TaskState => {
  request.signal?.throwIfAborted()
  request.readParent(request.target.parent)
  const current = directSubagent(saved, request.target.parent, child.id)
  const accepted = current.work!.inputs?.find((row) => row.requestId === request.requestId)
  if (accepted) {
    if (acceptedInputMismatch(resources, request.target.task, accepted.content, request.input.text, accepted.settlement, request.settlement))
      fail('INPUT_IDENTITY_REUSED', 'Child input identity was reused')
    return saved
  }
  if (current.attempt !== child.attempt) fail('ACTIVATION_CHANGED', 'Child activation changed')
  if (actorActivations(resources.scope).isClosing(saved, child.id)) fail('ACTIVATION_CLOSING', 'Child cleanup is already in progress')
  const input = { ...request.input, ...(request.settlement ? { settlement: request.settlement } : {}) }
  return { ...saved, children: saved.children.map((row) => (row.id === child.id ? continueSubagent(row, message, request.requestId, input) : row)) }
}

const acceptedInputMismatch = (resources: Resources, task: TaskState, content: BlobRef, text: string, stored: SubagentSettlement | undefined, incoming: SubagentSettlement | undefined): boolean =>
  resources.readArtifact(task.projectId, content) !== text || canonicalJson(stored ?? null) !== canonicalJson(incoming ?? null)

const activationConfigurationBusy = (child: ChildState, work: NonNullable<ChildState['work']>, input: SubagentSend): boolean =>
  !subagentAttemptFinished(child.phase) && (!!input.outputSchema || (!!input.resultDelivery && input.resultDelivery !== work.activation!.delivery))

const fail: (code: string, message: string) => never = (code, message) => {
  throw new SubagentError(code, message)
}

const directSubagent = (task: TaskState, parent: SubagentParent, childId: string): ChildState => {
  const child = task.children.find((row) => row.id === childId && row.version === task.version && row.work?.parentId === parent.id && row.work.subagent?.parentSessionId === parent.sessionId)
  return child ?? fail('CHILD_UNAVAILABLE', 'Child is not a direct member of this parent')
}

/** Compose the command receipt with the child update, rechecking live state on every commit attempt. */
export const receiveSubagentContinuation = async (resources: Resources, request: CommandContinuation): Promise<TaskState> => {
  const actors = actorActivations(resources.scope)
  const { action } = request
  let task = request.task
  let child = task.children.find((row) => row.id === action.childId)
  if (child?.work?.subagent && subagentAttemptFinished(child.phase)) {
    await actors.drain(task, child.id)
    task = resources.readTask(task.taskId)
    child = task.children.find((row) => row.id === action.childId)
  }
  const accepted = child?.work?.inputs?.find((row) => row.requestId === action.requestId)
  const cold = child?.work && !accepted && request.reason(task) === null && !actors.has(task, child.id)
  return actors.admit(task, async (reserve) => {
    const reserved =
      !!cold &&
      reserve(
        child!.id,
        child!.work!.parentId,
        child!.work!.subagent && subagentAttemptFinished(child!.phase) ? child!.attempt + 1 : child!.attempt,
        resources.executionSettings().settings.maxActiveSubagents,
      )
    // Rejections still commit a receipt; admission returns any unused reservation.
    const capacityRejection = cold ? (child!.work!.depth > resources.executionSettings().settings.maxDepth ? 'depth_limit_reached' : !reserved ? 'activation_limit_reached' : null) : null
    const message =
      request.reason(task) === null && !capacityRejection ? (accepted?.content ?? resources.writeArtifact({ ...resources.scope, projectId: task.projectId }, Buffer.from(action.text))) : null
    const state = await resources.updateTask(task.taskId, (saved): TaskState => request.apply(saved, { rejected: capacityRejection ?? request.reason(saved), message }))
    return { state, accepted: state.control!.receipts.at(-1)?.result.status === 'applied' ? [action.childId] : [] }
  })
}

export const validateSubagentOutputSchema = (value: SubagentSend['outputSchema']): void => {
  if (!value) return
  if (JSON.stringify(value).length > 32768) fail('INVALID_OUTPUT_SCHEMA', 'Output schema exceeds 32 KiB')
  try {
    Compile(value as TSchema)
  } catch {
    fail('INVALID_OUTPUT_SCHEMA', 'Output schema cannot be compiled')
  }
}

/** A new activation retains the conversation, while sealing the previous attempt for history readers. */
export const continueSubagent = (
  child: ChildState,
  content: BlobRef,
  requestId: string,
  input: Pick<SubagentSend, 'delivery' | 'resultDelivery' | 'outputSchema'> & { settlement?: SubagentSettlement | undefined } = {},
): ChildState => {
  const work = child.work!
  const active = !subagentAttemptFinished(child.phase)
  const { execution: _execution, lifecycle: _lifecycle, completion: _completion, ...retainedAgent } = work.agent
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
        ...(active ? work.agent : retainedAgent),
        ...(!active ? { status: 'idle' as const, draft: null } : work.agent.status === 'waiting_children' ? { status: 'idle' as const, draft: null } : {}),
        pendingInputs: [...work.agent.pendingInputs, content],
        notice: '',
      },
    },
  }
}

/** Validate the persisted configuration without substituting the current parent's settings. */
export const verifySubagentResume = (resources: Resources, task: TaskState, child: ChildState): void => {
  const work = child.work!
  verifySubagentAvailability(resources, task, child, work)
  verifySubagentModel(resources, work)
  verifySubagentCapabilities(resources, task, work)
}

const verifySubagentAvailability = (resources: Resources, task: TaskState, child: ChildState, work: NonNullable<ChildState['work']>): void => {
  if (actorActivations(resources.scope).isClosing(task, child.id)) fail('ACTIVATION_CLOSING', 'Child cleanup is already in progress')
  if (!work.subagent || !work.activation || work.disposed) fail('CONTINUATION_UNAVAILABLE', 'The child has no available Pi descriptor')
  if (subagentAttemptFinished(child.phase) && (hasUnknownPiEffects(task, child.id) || task.reservations?.some((row) => row.actorId === child.id && row.status === 'reserved')))
    fail('UNKNOWN_EFFECT_REQUIRES_REVIEW', 'Unresolved child operations cannot be replayed')
}

const verifySubagentModel = (resources: Resources, work: NonNullable<ChildState['work']>): void => {
  if (work.agent.mode !== 'real') return
  if (!work.agent.model || !resources.models || !work.subagent!.modelRoute) fail('CONFIGURATION_UNAVAILABLE', 'The saved child model is unavailable')
  try {
    if (!sameModelRoute(resources.models.resolve(work.agent.model).model, work.subagent!.modelRoute)) throw new Error('Model configuration changed')
  } catch {
    fail('CONFIGURATION_UNAVAILABLE', 'The saved child model configuration is unavailable or changed')
  }
}

const verifySubagentCapabilities = (resources: Resources, task: TaskState, work: NonNullable<ChildState['work']>): void => {
  const project = resources.projectSnapshot(task.projectId)
  if (!project || (work.agent.mode === 'real' && (!project.permissions.modelSend || !work.subagent!.authorization.modelSend))) fail('PERMISSION_REVOKED', 'Child model permission is unavailable')
  verifyPiInputs(resources.registry, task, work.agent, project)
  if (!work.agent.capabilities) fail('CONFIGURATION_UNAVAILABLE', 'The saved child tool composition is unavailable')
  verifyCapabilities(work.agent.capabilities, 'agent', project.permissions.fileAccess && work.subagent!.authorization.fileAccess, resources.trustedSkills, false, resources.registry)
}
