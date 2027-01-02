/**
 * Module: platform/process/process-output-buffer
 * Responsibility: maintain bounded, ANSI-safe process output chunks for one supervised process.
 * Boundary: pure output state mutation; no IPC, process lifecycle or cleanup concerns.
 */
import type { ProcessOutput } from '@workspace/shared/capabilities'
import { advanceOutputAnsi, outputAnsiText, processOutputByteLimit, processOutputChunkLimit, processOutputStyledResetMarker, type OutputAnsiState } from './output-ansi.ts'
import type { ProcessEvent } from './process-protocol.ts'

export interface ProcessOutputBuffer {
  sequence: number
  size: number
  truncated: boolean
  chunks: ProcessOutput['chunks']
  chunkStates: OutputAnsiState[]
  scan: OutputAnsiState
  output?: ((chunk: ProcessOutput['chunks'][number], truncated: boolean) => void) | undefined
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

const dropLeadingChunk = (session: ProcessOutputBuffer): void => {
  const droppedChunk = session.chunks.shift()!
  session.chunkStates.shift()
  session.size -= Buffer.byteLength(droppedChunk.text)
  session.truncated = true
}

const trimOverflowChunks = (session: ProcessOutputBuffer): boolean => {
  let dropped = false
  while (session.chunks.length > 0 && (session.size > processOutputByteLimit || session.chunks.length > 256)) {
    dropLeadingChunk(session)
    dropped = true
  }
  return dropped
}

const leadingTextSuffix = (start: OutputAnsiState, text: string): { suffix: string; mode: OutputAnsiState['mode'] } => {
  if (start.mode === 'text') return { suffix: text, mode: start.mode }
  const scanned = advanceOutputAnsi(start, text, true)
  return { suffix: scanned.state.mode === 'text' ? text.slice(scanned.index) : '', mode: scanned.state.mode }
}

/** Sanitize the first retained chunk after a drop; returns true when the whole chunk was discarded. */
const sanitizeLeadingChunk = (session: ProcessOutputBuffer): boolean => {
  const start = session.chunkStates[0]!
  const chunk = session.chunks[0]!
  const { suffix, mode } = leadingTextSuffix(start, chunk.text)
  if (mode !== 'text') {
    dropLeadingChunk(session)
    return true
  }
  const overflow = suffix.length + processOutputStyledResetMarker.length - processOutputChunkLimit
  const clipped = overflow > 0 ? sliceProcessOutputText(suffix, overflow) : suffix
  if (!clipped && (session.chunkStates[1] ?? session.scan).mode !== 'text') {
    dropLeadingChunk(session)
    return true
  }
  const replacement = `${processOutputStyledResetMarker}${clipped}`
  session.size += Buffer.byteLength(replacement) - Buffer.byteLength(chunk.text)
  chunk.text = replacement
  session.chunkStates[0] = outputAnsiText()
  session.truncated = true
  return false
}

export const trimProcessChunks = (session: ProcessOutputBuffer): void => {
  let dropped = false
  for (;;) {
    dropped = trimOverflowChunks(session) || dropped
    if (session.chunks.length === 0) return
    if (session.chunkStates[0]!.mode === 'text' && !dropped) return
    if (sanitizeLeadingChunk(session)) {
      dropped = true
      continue
    }
    if (session.size <= processOutputByteLimit && session.chunks.length <= 256) return
  }
}

export const appendProcessOutput = (session: ProcessOutputBuffer, message: Extract<ProcessEvent, { type: 'output' }>): void => {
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
