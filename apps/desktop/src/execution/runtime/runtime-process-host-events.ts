/**
 * Module: execution/runtime/runtime-process-host-events
 * Responsibility: validation and handling of private Runtime utility process events and exits.
 * Boundary: validate messages before touching storage or the public bridge; main owns commit confirmation.
 */
import { appendTaskStream, streamMessageId } from '../../sessions/task-stream-projection.ts'
import { isRuntimeEvent, type PiResponse, type RuntimeEvent } from './runtime-protocol.ts'
import { notifyRuntimeStream, sendRuntimeCommand, updateRuntimeStatus, type ActiveRuntimeRun, type RuntimeHostState } from './runtime-process-host-state.ts'

type PiRequestEvent = Extract<RuntimeEvent, { type: 'pi-request' }>
type PiDoneEvent = Extract<RuntimeEvent, { type: 'pi-done' }>
type PiPartialEvent = Extract<RuntimeEvent, { type: 'pi-partial' }>
type CommitEvent = Extract<RuntimeEvent, { type: 'commit' }>
type StatusEvent = Extract<RuntimeEvent, { type: 'status' }>

/** Wire spawn, validated message and exit handlers to one private Runtime utility process. */
export const wireRuntimeEvents = (state: RuntimeHostState): void => {
  state.child.once('spawn', (): void => {
    state.spawned = true
    state.child.postMessage({ type: 'initialize', checkpoint: state.storage.checkpoint() }, [state.control.port2])
    if (state.closing) sendRuntimeCommand(state, { type: 'shutdown' })
  })
  state.child.on('message', (message: unknown): void => handleRuntimeMessage(state, message))
  state.child.once('exit', (code: number): void => handleRuntimeExit(state, code))
}

/** Validate one private Runtime event before applying any host state transition. */
export const handleRuntimeMessage = (state: RuntimeHostState, message: unknown): void => {
  if (!isRuntimeEvent(message)) {
    updateRuntimeStatus(state, { ...state.status, phase: 'failed', error: 'Runtime 返回了无效消息。' })
    state.rejectStop?.(new Error('Invalid Runtime message'))
    return
  }
  if (message.type === 'pi-request') handlePiRequest(state, message)
  else if (message.type === 'pi-done') handlePiDone(state, message)
  else if (message.type === 'pi-partial') handlePiPartial(state, message)
  else if (message.type === 'commit') handleCommit(state, message)
  else if (message.type === 'status') handleStatus(state, message)
  else state.stopped = true
}

const handlePiRequest = (state: RuntimeHostState, message: PiRequestEvent): void => {
  const active = state.runs.get(message.runId)
  if (!active || active.run.runId !== message.runId || message.id <= active.lastId) return
  active.lastId = message.id
  if (message.operation.kind === 'request-error' && active.stream?.requestId === message.operation.requestId) {
    active.stream = { ...active.stream, interrupted: true }
    notifyRuntimeStream(state, active.run.taskId)
  }
  const commit = active.handle(message.operation).then(
    (reply): void => applyPiReply(state, message, active, reply),
    (): void => sendRuntimeCommand(state, { type: 'pi-reply', runId: message.runId, id: message.id, reply: null }),
  )
  state.commits.add(commit)
  void commit.finally((): void => {
    state.commits.delete(commit)
  })
}

const applyPiReply = (state: RuntimeHostState, message: PiRequestEvent, active: ActiveRuntimeRun, reply: PiResponse): void => {
  updatePiReplyStream(active, message, reply)
  notifyRuntimeStream(state, active.run.taskId)
  sendRuntimeCommand(state, { type: 'pi-reply', runId: message.runId, id: message.id, reply })
}

const updatePiReplyStream = (active: ActiveRuntimeRun, message: PiRequestEvent, reply: PiResponse): void => {
  if (reply.isError) return
  const operation = message.operation
  if (operation.kind === 'request' && active.stream?.requestId !== operation.requestId) {
    const { previous = [], ...last } = active.stream ?? { runId: message.runId, requestId: '', text: '', truncated: false, committedId: null }
    active.stream = {
      id: streamMessageId(message.runId, operation.requestId),
      runId: message.runId,
      requestId: operation.requestId,
      text: '',
      truncated: false,
      committedId: null,
      previous: [...previous, ...(last.text ? [last] : [])].slice(-30),
    }
  }
  if (operation.kind === 'message' && active.stream && active.stream.requestId === operation.requestId)
    active.stream = { ...active.stream, committedId: 'committed' in reply && reply.committed ? (active.stream.id ?? null) : null, interrupted: operation.failed ?? false }
}

const handlePiDone = (state: RuntimeHostState, message: PiDoneEvent): void => {
  const active = state.runs.get(message.runId)
  if (!active) return
  state.runs.delete(message.runId)
  notifyRuntimeStream(state, active.run.taskId)
  active.cleanup()
  if (message.failed) active.reject(new Error('Pi run failed; inspect committed checkpoint'))
  else active.resolve()
}

const handlePiPartial = (state: RuntimeHostState, message: PiPartialEvent): void => {
  const active = state.runs.get(message.runId)
  if (active) {
    active.stream = appendTaskStream(active.stream, message.requestId, message.text, message.sequence)
    notifyRuntimeStream(state, active.run.taskId)
  }
}

const handleCommit = (state: RuntimeHostState, message: CommitEvent): void => {
  if (message.id <= state.lastCommitId) {
    sendRuntimeCommand(state, { type: 'rejected', id: message.id })
    return
  }
  state.lastCommitId = message.id
  void state.storage.commitCheckpoint(message.checkpoint).then(
    (): void => {
      sendRuntimeCommand(state, { type: 'committed', id: message.id, checkpoint: message.checkpoint })
    },
    (error: unknown): void => {
      console.error('Checkpoint save failed:', error)
      sendRuntimeCommand(state, { type: 'rejected', id: message.id })
    },
  )
}

const handleStatus = (state: RuntimeHostState, message: StatusEvent): void => {
  if (message.status.completedProbes > state.storage.checkpoint().completedProbes) {
    updateRuntimeStatus(state, { ...state.status, phase: 'failed', error: 'Runtime 报告了未确认的检查点。' })
    state.rejectStop?.(new Error('Unconfirmed Runtime status'))
    return
  }
  updateRuntimeStatus(state, message.status)
  if (state.status.phase === 'failed') state.rejectStop?.(new Error(state.status.error ?? 'Runtime failed'))
}

const handleRuntimeExit = (state: RuntimeHostState, code: number): void => {
  state.exited = true
  clearInterval(state.heartbeat)
  state.control.port1.close()
  for (const active of state.runs.values()) {
    notifyRuntimeStream(state, active.run.taskId)
    active.cleanup()
    active.reject(new Error('Pi Runtime exited'))
  }
  state.runs.clear()
  if (!state.stopped) updateRuntimeStatus(state, { ...state.status, phase: 'failed', probeRunning: false, error: `Runtime 已退出 (${code})；保留最近确认快照。` })
}
