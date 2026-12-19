/**
 * Module: sessions/conversation-history-model
 * Responsibility: shared history read cache, file authorization checks, turn outline projection and byte-bounded readers.
 * Boundary: pure projections and per-request caches over history resources; no global reader state.
 */
import { type ConversationView } from '@workspace/shared/sessions'
import { type TaskConversationView } from '@workspace/shared/resources'
import { type HistoryPin, type TaskState } from '@workspace/shared/tasks'
import { type Resources, scanBytes } from './conversation-history-index.ts'
import { readHistoryPin } from './history-pin.ts'

/** Memoized success or failure for one history pin lookup. */
export type ReadResult<T> = { value: T } | { error: unknown }
/** One resolved task head with optional conversation identity and fork metadata. */
export interface HistoryHead {
  task: TaskState
  identity?: Omit<ConversationView, 'goal'> | undefined
  inherited: boolean
  boundary?: number | undefined
}
/** Per-request shared cache for history pins and project snapshots. */
export interface HistoryRead {
  head?: HistoryHead
  pin: (projectId: string, pin: HistoryPin) => TaskState
  project: Resources['projectSnapshot']
}
/** Outline projection with turn authorization results and missing-lineage marker. */
export interface ResolvedHistory extends HistoryHead {
  turns: { task: TaskState; authorized: boolean }[]
  missing: boolean
}
/** Maximum preview bytes accumulated in one history page window. */
export const pageBytes = 64000
/** Maximum preview bytes returned for one history message. */
export const previewBytes = 4000

/** A failed strict read and its fallback share facts, including failures, only for this request. */
export const createHistoryRead = (resources: Resources): HistoryRead => {
  const pins = new Map<HistoryPin, ReadResult<TaskState>>()
  let project: ReadResult<ReturnType<Resources['projectSnapshot']>> | undefined
  return {
    pin: (projectId, pin) => {
      let result = pins.get(pin)
      if (!result) {
        try {
          result = { value: readHistoryPin(resources, projectId, pin) }
        } catch (error) {
          result = { error }
        }
        pins.set(pin, result)
      }
      if ('error' in result) throw result.error
      return result.value
    },
    project: (projectId) => {
      if (!project) {
        try {
          project = { value: resources.projectSnapshot(projectId) }
        } catch (error) {
          project = { error }
        }
      }
      if ('error' in project) throw project.error
      return project.value
    },
  }
}

/** Verify every file pin is still readable and actively granted in the project snapshot. */
export const filesAuthorized = (task: TaskState, project: ReturnType<Resources['projectSnapshot']>): boolean => {
  const files = task.agent?.inputs?.files
  return (
    !!project &&
    !!files &&
    files.every(
      (pin) =>
        project.permissions.fileAccess &&
        project.files.some(
          (file) => file.readable && file.id === pin.fileId && file.version === pin.version && file.hash === pin.hash && project.grants.some((grant) => grant.id === file.grantId && grant.active),
        ),
    )
  )
}

/** A broken lineage suppresses sensitive fields globally; otherwise authority follows the turn prefix. */
export const projectOutline = (resources: Resources, history: ResolvedHistory): TaskConversationView => {
  let authorized = !history.missing
  const ancestors = history.turns.slice(0, -1)
  const turns = history.turns.map(({ task, authorized: allowed }, order): NonNullable<TaskConversationView['turns']>[number] => {
    authorized &&= allowed
    const rootId = history.identity?.rootTaskId === task.taskId ? history.identity.firstTurnId : undefined
    const previousPin = task.conversation?.history.at(-1)
    const previous = previousPin ? ancestors.find(({ task }) => task.taskId === previousPin.taskId && task.version === previousPin.version)?.task : undefined
    const pin = history.task.conversation?.history.find((pin) => pin.taskId === task.taskId && pin.version === task.version)
    const inherited = history.inherited || !!pin?.snapshot
    const boundary = pin?.boundary ?? (inherited ? (pin ? undefined : history.boundary) : resources.taskBoundary?.(task.taskId, task.version, task.revision))
    const preview = history.identity?.turns
      .find((turn) => turn.taskId === task.taskId)
      ?.text.replace(/\s+/g, ' ')
      .slice(0, 120)
    return {
      ...(boundary === undefined ? {} : { forkBoundary: boundary }),
      ...(inherited ? { inherited: true } : {}),
      ...(task.agent?.execution ? { execution: task.agent.execution } : {}),
      todos: authorized ? (task.agent?.todos ?? null) : null,
      ...(authorized && task.agent?.workspaceChanges && task.agent.workspaceChanges.turnId === task.agent.execution?.turnId ? { workspaceChanges: task.agent.workspaceChanges } : {}),
      id: task.conversation?.turnId ?? rootId ?? task.taskId,
      taskId: task.taskId,
      taskVersion: task.version,
      attempt: task.attempt,
      revision: task.revision,
      order,
      ...(preview === undefined ? {} : { preview }),
      phase: task.phase,
      elapsedMs: previousPin && !previous ? null : Math.max(0, (task.agent?.elapsedMs ?? 0) - (previous?.agent?.elapsedMs ?? 0)),
      toolCount: task.tools.length,
      completedTools: task.tools.filter((tool) => !!tool.result && !tool.recovery).length,
    }
  })
  return { messages: [], turns, truncated: false, unavailable: !authorized }
}

/** Share verified blobs within one authorized call and charge each physical read once. */
export const budgetReader = (readArtifact: Resources['readArtifact'], message: string): { read: Resources['readArtifact']; exhausted: Error } => {
  let bytes = 0
  const blobs = new Map<string, string>()
  const exhausted = new Error(message)
  return {
    exhausted,
    read: (projectId, ref) => {
      const cached = blobs.get(ref.id)
      if (cached !== undefined) return cached
      if (bytes + ref.bytes > scanBytes) throw exhausted
      bytes += ref.bytes
      const text = readArtifact(projectId, ref)
      blobs.set(ref.id, text)
      return text
    },
  }
}

/** Cut at a UTF-8 boundary, keeping every returned chunk independently decodable. */
export const cut = (text: string | Buffer, bytes: number): string => {
  const buffer = typeof text === 'string' ? Buffer.from(text) : text
  let end = Math.min(bytes, buffer.length)
  while (end > 0 && end < buffer.length && (buffer[end]! & 0xc0) === 0x80) end--
  return buffer.subarray(0, end).toString('utf8')
}
