/**
 * Module: resources/workspace/workspace-fs-read
 * Responsibility: bounded line-buffered text accumulation and binary sample checks for workspace reads.
 * Boundary: pure line collection over caller-supplied chunks; no filesystem access.
 */
import type { WorkspaceReadResult, WorkspaceTarget } from '@workspace/shared/resources'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import { workspaceLimits } from './workspace-fs-limits.ts'

/** Mutable bounded line accumulator for one workspace read window. */
export interface WorkspaceLineAccumulator {
  offset: number
  limit: number
  lines: WorkspaceReadResult['lines']
  totalLines: number
  outputBytes: number
  truncatedByBytes: boolean
  truncatedLines: boolean
  pending: string
}

/** Create an empty line accumulator for the requested offset and limit. */
export const createWorkspaceLineAccumulator = (offset: number, limit: number): WorkspaceLineAccumulator => ({
  offset,
  limit,
  lines: [],
  totalLines: 0,
  outputBytes: 0,
  truncatedByBytes: false,
  truncatedLines: false,
  pending: '',
})

/** Flush the pending line into the bounded window while still counting every line. */
export const flushWorkspaceLine = (state: WorkspaceLineAccumulator): void => {
  state.totalLines++
  const raw = state.pending.endsWith('\r') ? state.pending.slice(0, -1) : state.pending
  state.pending = ''
  if (state.truncatedByBytes || state.totalLines < state.offset || state.lines.length >= state.limit) return
  const length = /[\uD800-\uDBFF]/u.test(raw[workspaceLimits.lineChars - 1] ?? '') ? workspaceLimits.lineChars - 1 : workspaceLimits.lineChars
  const cut = raw.length > workspaceLimits.lineChars
  const text = cut ? `${raw.slice(0, length)}... (line truncated to ${workspaceLimits.lineChars} chars)` : raw
  const bytes = Buffer.byteLength(text) + (state.lines.length ? 1 : 0)
  if (state.outputBytes + bytes > workspaceLimits.readBytes) {
    state.truncatedByBytes = true
    return
  }
  state.outputBytes += bytes
  state.truncatedLines ||= cut
  state.lines.push({ number: state.totalLines, text })
}

/** Consume a decoded text chunk, splitting lines without exceeding the pending-line bound. */
export const consumeWorkspaceReadChunk = (state: WorkspaceLineAccumulator, chunk: string): void => {
  let start = 0
  let newline = chunk.indexOf('\n')
  while (newline >= 0) {
    state.pending += chunk.slice(start, Math.min(newline, start + workspaceLimits.lineChars + 1 - state.pending.length))
    flushWorkspaceLine(state)
    start = newline + 1
    newline = chunk.indexOf('\n', start)
  }
  state.pending += chunk.slice(start, start + workspaceLimits.lineChars + 1 - state.pending.length)
}

/** Reject a binary sample before it contributes to workspace text decoding. */
export const assertWorkspaceTextSample = (chunk: Buffer, sampled: number, target: WorkspaceTarget): void => {
  if (sampled < 8192 && chunk.subarray(0, 8192 - sampled).includes(0)) throw new ToolExecutionError('FS_NOT_TEXT', `cannot read "${target.path}": binary file`)
}
