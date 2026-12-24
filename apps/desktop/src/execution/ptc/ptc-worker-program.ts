/**
 * Module: execution/ptc/ptc-worker-program
 * Responsibility: minimal source adaptation for pi-codemode async-function execution.
 * Boundary: adds inspect helper and turns the final statement expression into the result.
 */
import { parse } from 'acorn'
import type { ExpressionStatement } from 'acorn'
import type { PtcEvaluation } from './ptc-protocol.ts'

const INSPECT_SHIM = 'const inspect = (...values) => { for (const value of values) text(value === undefined ? "undefined" : value); };'

const sourceWithoutHashbang = (code: string): string => code.replace(/^#![^\n]*/, '')

const finalExpressionReturn = (source: string): string => {
  const root = parse(source, { ecmaVersion: 'latest', allowAwaitOutsideFunction: true, allowReturnOutsideFunction: false })
  const last = root.body.at(-1) as ExpressionStatement | undefined
  if (last?.type !== 'ExpressionStatement') return source
  const expression = source.slice(last.start, last.end).replace(/;\s*$/, '')
  return `${source.slice(0, last.start)}return (${expression})${source.slice(last.end)}`
}

/** Prepare submitted JavaScript for the pi-codemode async-function VM. */
export const preparePtcProgram = (data: PtcEvaluation): string => {
  const source = sourceWithoutHashbang(data.code)
  if (data.programFormat === 'function-body') return `${INSPECT_SHIM}\n${source}`
  const prefixed = data.programFormat === 'repl' && source.trimStart().startsWith('{') ? `;${source}` : source
  return `${INSPECT_SHIM}\n${finalExpressionReturn(prefixed)}`
}
