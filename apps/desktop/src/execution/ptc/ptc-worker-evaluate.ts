/**
 * Module: execution/ptc/ptc-worker-evaluate
 * Responsibility: one QuickJS code-mode execution inside the PTC worker process.
 * Boundary: bridges host tools/store/limits into pi-codemode without exposing host objects.
 */
import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { CodemodeSandbox, loadQuickJSWasm, type CodemodeResult } from '@earendil-works/pi-codemode'
import type { PtcEvaluation } from './ptc-protocol.ts'
import { preparePtcProgram } from './ptc-worker-program.ts'
import type { PtcWorkerLimits, PtcWorkerControl } from './ptc-worker-support.ts'
import { createPtcTools } from './ptc-worker-support.ts'

const packagedAssetPath = (file: string): string | undefined => {
  const path = fileURLToPath(new URL(file, import.meta.url))
  return existsSync(path) ? path : undefined
}

/** Execute one prepared evaluation against the current JSON store snapshot. */
export const evaluatePtcProgram = async (options: {
  data: PtcEvaluation
  limits: PtcWorkerLimits
  store: Record<string, unknown>
  rpc: PtcWorkerControl['rpc']
  isActive: () => boolean
  signal: AbortSignal
}): Promise<CodemodeResult> => {
  const { data, limits, store, rpc, isActive, signal } = options
  const workerPath = packagedAssetPath('./codemode-worker.cjs')
  const wasmPath = packagedAssetPath('./quickjs.wasm')
  const sandbox = new CodemodeSandbox({
    tools: createPtcTools(data, rpc, isActive, limits.maxPendingCalls),
    timeoutMs: data.timeoutMs ?? limits.timeoutMs,
    memoryLimitBytes: limits.maxOldGenerationSizeMb * 1024 * 1024,
    ...(wasmPath === undefined ? {} : { wasm: loadQuickJSWasm(wasmPath) }),
    ...(workerPath === undefined ? {} : { workerUrl: pathToFileURL(workerPath) }),
  })
  try {
    return await sandbox.execute(preparePtcProgram(data), { store, signal })
  } finally {
    await sandbox.close()
  }
}
