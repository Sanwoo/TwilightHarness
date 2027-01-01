/**
 * Module: platform/process/process-session
 * Responsibility: per-process supervisor state, IPC handling, RPC revocation and managed handle lifecycle.
 * Boundary: owns one child process session supplied by the host; host capacity and sandbox resolution stay outside.
 */
import type { ChildProcess } from 'node:child_process'
import { ProcessResultSchema, type ProcessLaunch, type ProcessOutput, type ProcessResult } from '@workspace/shared/capabilities'
import { matchesSchema, parseDto, snapshotJsonValue } from '@workspace/shared/common'
import { rm } from 'node:fs/promises'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import type { ConfinedProcess } from '../sandbox/sandbox.ts'
import { classifyProcess } from './process-classify.ts'
import { advanceOutputAnsi, outputAnsiText, processOutputByteLimit, processOutputChunkLimit, processOutputStyledResetMarker, type OutputAnsiState } from './output-ansi.ts'
import { ProcessEventSchema, type ProcessCommand, type ProcessEvent } from './process-protocol.ts'
import type { ManagedProcess, ProcessHostContext, ProcessRpc, ProcessServiceOptions } from './process-host.ts'

/** Session input captured when the host has spawned the supervisor child. */
export interface ProcessSessionInput {
  context: ProcessHostContext
  id: string
  launch: ProcessLaunch
  confined: ConfinedProcess
  directory: string
  env: Record<string, string>
  child: ChildProcess
  rpc?: ProcessRpc | undefined
  service?: ProcessServiceOptions | undefined
  signal: AbortSignal
  output?: ((chunk: ProcessOutput['chunks'][number], truncated: boolean) => void) | undefined
}

/** Mutable state for one live supervisor process and its bounded output/RPC queues. */
export interface ProcessSession extends ProcessSessionInput {
  pid: number | null
  exit: Extract<ProcessEvent, { type: 'exit' }> | undefined
  cancelled: string | null
  failure: ProcessResult['error']
  exited: boolean
  sequence: number
  size: number
  truncated: boolean
  inputClosed: boolean
  readiness: Promise<void>
  started: () => void
  chunks: ProcessOutput['chunks']
  chunkStates: OutputAnsiState[]
  scan: OutputAnsiState
  rpcAbort: AbortController
  allowed: Set<string>
  lastRpc: number
  pendingRpc: number
  rpcWork: Promise<void>
  reads: Set<Promise<void>>
  result: Promise<ProcessResult>
  abortListener: (() => void) | undefined
}

/** Create a process session, register all child listeners before returning and expose its managed handle state. */
export const createProcessSession = (input: ProcessSessionInput): ProcessSession => {
  const deferred = Promise.withResolvers<ProcessResult>()
  const readiness = Promise.withResolvers<void>()
  const rpcAbort = new AbortController()
  const session: ProcessSession = {
    ...input,
    pid: null,
    exit: undefined,
    cancelled: null,
    failure: null,
    exited: false,
    sequence: 0,
    size: 0,
    truncated: false,
    inputClosed: !input.launch.pty && input.launch.input !== undefined,
    readiness: readiness.promise,
    started: readiness.resolve,
    chunks: [],
    chunkStates: [],
    scan: outputAnsiText(),
    rpcAbort,
    allowed: new Set(input.rpc?.tools),
    lastRpc: 0,
    pendingRpc: 0,
    rpcWork: Promise.resolve(),
    reads: new Set(),
    result: deferred.promise,
    abortListener: undefined,
  }
  attachProcessListeners(session)
  attachProcessResult(session, deferred)
  return session
}

const attachProcessListeners = (session: ProcessSession): void => {
  const abort = (): void => abortProcessSession(session)
  session.abortListener = abort
  session.signal.addEventListener('abort', abort, { once: true })
  session.child.on('message', (message: unknown): void => {
    handleProcessMessage(session, message)
  })
  session.child.once('error', (error): void => {
    session.failure = { code: 'PROCESS_HOST_FAILED', message: error.message.slice(0, 2000) }
  })
}

const attachProcessResult = (session: ProcessSession, deferred: PromiseWithResolvers<ProcessResult>): void => {
  session.child.once('close', (): void => {
    session.exited = true
    session.started()
    if (session.abortListener) session.signal.removeEventListener('abort', session.abortListener)
    void finalizeProcessResult(session).then(deferred.resolve, deferred.reject)
  })
}

const sendProcessCommand = (session: ProcessSession, command: ProcessCommand): void => {
  if (!session.exited && session.child.connected) session.child.send(command, (): void => {})
}

const abortProcessSession = (session: ProcessSession): void => {
  const reason = (session.cancelled ??= session.signal.reason instanceof Error ? session.signal.reason.message.slice(0, 300) : 'aborted')
  session.rpcAbort.abort()
  sendProcessCommand(session, { type: 'cancel', reason })
}

const revokeProcessTools = async (session: ProcessSession): Promise<void> => {
  session.rpcAbort.abort(new Error('Process tool authority revoked'))
  await session.rpcWork
  await Promise.all(session.reads)
}

const handleProcessMessage = (session: ProcessSession, message: unknown): void => {
  if (!matchesSchema(ProcessEventSchema, message)) {
    session.failure = { code: 'PROCESS_PROTOCOL_INVALID', message: 'Supervisor returned an invalid frame' }
    abortProcessSession(session)
    return
  }
  if (message.type === 'started') {
    session.pid = message.pid
    session.started()
  } else if (message.type === 'output') {
    appendProcessOutput(session, message)
  } else if (message.type === 'exit') {
    session.exit = message
    session.rpcAbort.abort()
  } else {
    handleProcessRpcCall(session, message)
  }
}

const sliceProcessOutputText = (text: string, minimumSkip: number): string => {
  let state = outputAnsiText()
  let index = 0
  while (index < text.length && (index < minimumSkip || state.mode !== 'text')) {
    state = advanceOutputAnsi(state, text[index]!, false).state
    index += 1
  }
  if (index > 0 && index < text.length && text.charCodeAt(index - 1) >= 0xd800 && text.charCodeAt(index - 1) <= 0xdbff && text.charCodeAt(index) >= 0xdc00 && text.charCodeAt(index) <= 0xdfff)
    index += 1
  return text.slice(index)
}

const trimProcessChunks = (session: ProcessSession): void => {
  let dropped = false
  const dropFront = (): void => {
    const droppedChunk = session.chunks.shift()!
    session.chunkStates.shift()
    session.size -= Buffer.byteLength(droppedChunk.text)
    session.truncated = true
    dropped = true
  }
  for (;;) {
    while (session.chunks.length > 0 && (session.size > processOutputByteLimit || session.chunks.length > 256)) dropFront()
    if (session.chunks.length === 0) return
    const start = session.chunkStates[0]!
    if (start.mode === 'text' && !dropped) return
    const chunk = session.chunks[0]!
    const scanned = start.mode === 'text' ? undefined : advanceOutputAnsi(start, chunk.text, true)
    if (scanned && scanned.state.mode !== 'text') {
      dropFront()
      continue
    }
    const suffix = scanned ? chunk.text.slice(scanned.index) : chunk.text
    const overflow = suffix.length + processOutputStyledResetMarker.length - processOutputChunkLimit
    const clipped = overflow > 0 ? sliceProcessOutputText(suffix, overflow) : suffix
    if (!clipped && (session.chunkStates[1] ?? session.scan).mode !== 'text') {
      dropFront()
      continue
    }
    const replacement = `${processOutputStyledResetMarker}${clipped}`
    session.size += Buffer.byteLength(replacement) - Buffer.byteLength(chunk.text)
    chunk.text = replacement
    session.chunkStates[0] = outputAnsiText()
    session.truncated = true
    if (session.size <= processOutputByteLimit && session.chunks.length <= 256) return
  }
}

const appendProcessOutput = (session: ProcessSession, message: Extract<ProcessEvent, { type: 'output' }>): void => {
  const sequence = ++session.sequence
  const chunk = { sequence, stream: message.stream, text: message.text }
  session.chunks.push(chunk)
  session.chunkStates.push(session.scan)
  session.scan = advanceOutputAnsi(session.scan, message.text, false).state
  session.output?.({ sequence, stream: message.stream, text: message.text }, message.truncated)
  session.truncated ||= message.truncated
  session.size += Buffer.byteLength(message.text)
  trimProcessChunks(session)
}

const handleProcessRpcCall = (session: ProcessSession, call: Extract<ProcessEvent, { type: 'tool' }>): void => {
  const rpc = session.rpc
  if (!rpc || session.rpcAbort.signal.aborted || session.signal.aborted || call.id <= session.lastRpc || !session.allowed.has(call.name) || session.pendingRpc >= (rpc.maxPendingCalls ?? 16)) {
    sendProcessCommand(session, { type: 'rpc-result', id: call.id, result: { error: { code: 'PROCESS_RPC_DENIED', message: 'Unregistered, revoked, repeated or excessive tool request' } } })
    return
  }
  session.lastRpc = call.id
  session.pendingRpc++
  const invoke = async (): Promise<void> => {
    try {
      session.rpcAbort.signal.throwIfAborted()
      const result = snapshotJsonValue(await rpc.invoke(call.name, call.args, session.rpcAbort.signal))
      if (Buffer.byteLength(JSON.stringify(result)) > (rpc.maxMessageBytes ?? 65536)) throw new Error('Tool RPC result exceeds the control message limit')
      if (!session.rpcAbort.signal.aborted) sendProcessCommand(session, { type: 'rpc-result', id: call.id, result })
    } catch (error: unknown) {
      if (!session.rpcAbort.signal.aborted)
        sendProcessCommand(session, {
          type: 'rpc-result',
          id: call.id,
          result: { error: { code: 'PROCESS_RPC_FAILED', message: error instanceof Error ? error.message.slice(0, 2000) : 'Tool RPC failed' } },
        })
    } finally {
      session.pendingRpc--
    }
  }
  if (rpc.concurrentReads?.includes(call.name)) {
    const work = invoke()
    session.reads.add(work)
    void work.finally(() => session.reads.delete(work)).catch(() => {})
  } else session.rpcWork = session.rpcWork.then(invoke)
}

const processError = (session: ProcessSession): ProcessResult['error'] => {
  return session.failure ?? session.exit?.error ?? (!session.exit ? { code: 'PROCESS_HOST_FAILED', message: 'Supervisor exited without a cleanup acknowledgement; effects are unknown' } : null)
}

const finalizeProcessResult = async (session: ProcessSession): Promise<ProcessResult> => {
  await revokeProcessTools(session)
  await rm(session.directory, { recursive: true, force: true })
  const stdout = session.chunks
    .filter((chunk) => chunk.stream !== 'stderr')
    .map((chunk) => chunk.text)
    .join('')
  const stderr = session.chunks
    .filter((chunk) => chunk.stream === 'stderr')
    .map((chunk) => chunk.text)
    .join('')
  const error = processError(session)
  const reason = session.cancelled ?? session.exit?.cancellationReason ?? null
  const classification = classifyProcess(session.confined, session.exit?.exitCode ?? null, session.launch.pty ? stdout + stderr : stderr, error, reason)
  return parseDto(ProcessResultSchema, {
    id: session.id,
    pid: session.pid,
    ...classification,
    runner: session.confined.runner,
    enforcement: session.confined.enforcement,
    exitCode: session.exit?.exitCode ?? null,
    signal: session.exit?.signal ?? null,
    cancellationReason: reason,
    stdout,
    stderr,
    truncated: session.truncated,
  })
}

const readProcessOutput = (session: ProcessSession, after = 0): ProcessOutput => ({
  cursor: session.sequence,
  truncated: (session.chunks[0]?.sequence ?? session.sequence + 1) > after + 1 || session.truncated,
  chunks: session.chunks.filter((chunk) => chunk.sequence > after).map((chunk) => ({ ...chunk })),
})

const writeProcessInput = (session: ProcessSession, text: string): void => {
  if (session.inputClosed || session.exited || session.exit || session.cancelled || session.signal.aborted) throw new ToolExecutionError('PROCESS_CLOSED', 'Process input is closed')
  if (text.length > 32768) throw new ToolExecutionError('PROCESS_INPUT_LIMIT', 'Process input exceeds 32 KiB')
  sendProcessCommand(session, { type: 'input', text })
}

const endProcessInput = (session: ProcessSession): void => {
  if (!session.inputClosed) {
    session.inputClosed = true
    sendProcessCommand(session, { type: 'end' })
  }
}

const cancelProcess = (session: ProcessSession, reason = 'cancelled'): Promise<ProcessResult> => {
  if (!session.exit && !session.exited && !session.cancelled) {
    session.cancelled = reason.slice(0, 300)
    session.rpcAbort.abort()
    sendProcessCommand(session, { type: 'cancel', reason: session.cancelled })
  }
  return session.result
}

/** Build the managed process handle that exposes output, input, cancellation and release over the session. */
export const createProcessHandle = (session: ProcessSession): ManagedProcess => {
  const handle: ManagedProcess = {
    id: session.id,
    result: session.result,
    read: (after = 0) => readProcessOutput(session, after),
    input: (text): void => writeProcessInput(session, text),
    end: (): void => endProcessInput(session),
    cancel: (reason = 'cancelled') => cancelProcess(session, reason),
    revokeTools: () => revokeProcessTools(session),
    release: async (): Promise<void> => {
      await handle.cancel('released')
      session.context.active.delete(handle)
    },
  }
  return handle
}

/** Send the supervisor start frame with resolved sandbox executable, environment and limit options. */
export const sendProcessStartCommand = (session: ProcessSession): void => {
  sendProcessCommand(session, {
    type: 'start',
    launch: session.launch,
    executable: session.confined.executable,
    args: session.confined.args,
    env: { ...session.env, ...session.service?.env },
    ...(session.service ? { ownerDeadline: session.service.ownerDeadline, maxOutputBytes: session.service.maxOutputBytes } : {}),
    control: !!session.rpc,
    ...(session.rpc ? { ownerDeadline: session.rpc.ownerDeadline ?? false, maxMessageBytes: session.rpc.maxMessageBytes ?? 65536, maxPendingCalls: session.rpc.maxPendingCalls ?? 16 } : {}),
  })
}

/** Abort a process session from the host's abort listener without waiting for readiness. */
export const abortLiveProcessSession = (session: ProcessSession): void => {
  abortProcessSession(session)
}
