import type { Readable } from 'node:stream'
import split from 'split2'

interface JsonLineReader {
  write: (text: string) => void
  close: () => void
}

/** Control pipes budget the pending chunk; native output budgets each newline-delimited frame. */
export const createJsonLineReader = (options: {
  maxBytes: number
  budget: 'buffered' | 'frame'
  receive: (line: string) => void
  fail: (error: Error) => void
  limitMessage?: string
}): JsonLineReader => {
  let bufferedBytes = 0
  let closed = false
  const lines = split('\n', { maxLength: options.maxBytes })
  const close = (): void => {
    closed = true
    // Ending split2 would emit an unterminated tail as a complete protocol frame.
    lines.destroy()
  }
  const fail = (error: Error): void => {
    if (closed) return
    close()
    options.fail(error)
  }
  const admit = (text: string): boolean => {
    bufferedBytes += Buffer.byteLength(text)
    if (bufferedBytes <= options.maxBytes) return true
    fail(new Error(options.limitMessage ?? 'Control input byte limit exceeded'))
    return false
  }
  lines.on('data', (line: string): void => {
    if (closed) return
    if (options.budget === 'buffered') bufferedBytes -= Buffer.byteLength(line) + 1
    try {
      options.receive(line)
    } catch (error: unknown) {
      fail(error instanceof Error ? error : new Error(String(error)))
    }
  })
  lines.on('error', fail)
  return {
    close,
    write: (text): void => {
      if (closed) return
      if (options.budget === 'buffered') {
        if (admit(text)) lines.write(text)
        return
      }
      let offset = 0
      while (offset < text.length && !closed) {
        const newline = text.indexOf('\n', offset)
        const end = newline < 0 ? text.length : newline
        const part = text.slice(offset, end)
        if (!admit(part)) return
        lines.write(part)
        if (newline < 0) return
        bufferedBytes = 0
        lines.write('\n')
        offset = end + 1
      }
    },
  }
}

/** Decode UTF-8 before metering and discard unterminated input when its owner closes. */
export const readJsonLines = (stream: Readable, maxBytes: number, receive: (line: string) => void, fail: (error: Error) => void): void => {
  const reader = createJsonLineReader({ maxBytes, budget: 'buffered', receive, fail })
  stream.setEncoding('utf8')
  stream.on('data', reader.write)
  stream.on('close', reader.close)
}
