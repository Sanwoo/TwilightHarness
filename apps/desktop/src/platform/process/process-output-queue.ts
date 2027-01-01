import { advanceOutputAnsi, outputAnsiText, processOutputChunkLimit, processOutputStyledResetMarker, type OutputAnsiState } from './output-ansi.ts'

export type ProcessOutputStream = 'stdout' | 'stderr' | 'terminal'

export interface ProcessOutputQueueEvent {
  stream: ProcessOutputStream
  text: string
  truncated: boolean
}

interface QueuedOutput {
  stream: ProcessOutputStream
  text: string
  start: OutputAnsiState
}

export interface ProcessOutputQueue {
  receive: (stream: ProcessOutputStream, text: string) => void
  hasOutput: () => boolean
  shift: () => ProcessOutputQueueEvent | undefined
}

/** Bounded worker-side output tail that keeps the first retained chunk on a safe ANSI text boundary after drops. */
export const createProcessOutputQueue = (options: { maxBytes: () => number }): ProcessOutputQueue => {
  const items: QueuedOutput[] = []
  let bytes = 0
  let streamState = outputAnsiText()
  let pendingReset = false
  let detached = false
  let lastStream: ProcessOutputStream = 'stdout'

  const dropFront = (): void => {
    const dropped = items.shift()
    if (!dropped) return
    bytes -= Buffer.byteLength(dropped.text)
    lastStream = dropped.stream
  }

  const trim = (): void => {
    const maxBytes = options.maxBytes()
    const maxChunks = Math.max(1, Math.ceil(maxBytes / processOutputChunkLimit))
    let dropped = false
    while (items.length > 0 && (bytes > maxBytes || items.length > maxChunks)) {
      dropFront()
      dropped = true
    }
    if (dropped) pendingReset = true
    while ((pendingReset || detached) && items.length > 0 && items[0]!.start.mode !== 'text') {
      const item = items[0]!
      const scanned = advanceOutputAnsi(item.start, item.text, true)
      if (scanned.state.mode !== 'text') {
        dropFront()
        continue
      }
      const suffix = item.text.slice(scanned.index)
      if (!suffix) {
        dropFront()
        detached = false
        continue
      }
      bytes += Buffer.byteLength(suffix) - Buffer.byteLength(item.text)
      item.text = suffix
      item.start = outputAnsiText()
      detached = false
      break
    }
  }

  const receive = (stream: ProcessOutputStream, text: string): void => {
    for (let offset = 0; offset < text.length;) {
      let end = Math.min(offset + processOutputChunkLimit, text.length)
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--
      const chunk = text.slice(offset, end)
      offset = end
      const start = streamState
      streamState = advanceOutputAnsi(start, chunk, false).state
      items.push({ stream, text: chunk, start })
      bytes += Buffer.byteLength(chunk)
      trim()
    }
  }

  const shift = (): ProcessOutputQueueEvent | undefined => {
    if (pendingReset) {
      pendingReset = false
      detached = items.length === 0 && streamState.mode !== 'text'
      return { stream: items[0]?.stream ?? lastStream, text: processOutputStyledResetMarker, truncated: true }
    }
    const item = items.shift()
    if (!item) return undefined
    bytes -= Buffer.byteLength(item.text)
    return { stream: item.stream, text: item.text, truncated: false }
  }

  return { receive, hasOutput: () => items.length > 0 || pendingReset, shift }
}
