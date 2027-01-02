/**
 * Module: platform/process/process-finalize
 * Responsibility: revoke process tool authority and finalize a ProcessResult with bounded best-effort cleanup.
 * Boundary: cleanup failures never change the normal process classification or reject the result.
 */
import { rm } from 'node:fs/promises'
import { ProcessResultSchema, type ProcessResult } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { classifyProcess } from './process-classify.ts'
import type { ProcessSession } from './process-session.ts'

const CLEANUP_STEP_TIMEOUT_MS = 10_000

export const revokeProcessTools = async (session: ProcessSession): Promise<void> => {
  session.rpcAbort.abort(new Error('Process tool authority revoked'))
  await session.rpcWork
  await Promise.all(session.reads)
}

const settleCleanupStep = async (work: () => Promise<unknown>): Promise<void> => {
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      work().catch((): void => {}),
      new Promise<void>((resolve): void => {
        timer = setTimeout(resolve, CLEANUP_STEP_TIMEOUT_MS)
        timer.unref?.()
      }),
    ])
  } catch {
    // Cleanup failures never change the normal ProcessResult classification.
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const processError = (session: ProcessSession): ProcessResult['error'] => {
  return session.failure ?? session.exit?.error ?? (!session.exit ? { code: 'PROCESS_HOST_FAILED', message: 'Supervisor exited without a cleanup acknowledgement; effects are unknown' } : null)
}

export const finalizeProcessResult = async (session: ProcessSession): Promise<ProcessResult> => {
  try {
    session.failureUnsubscribe?.()
  } catch {
    // The failure listener may already be torn down by the sandbox host.
  }
  session.failureUnsubscribe = undefined
  try {
    await settleCleanupStep(() => revokeProcessTools(session))
    await settleCleanupStep(() => rm(session.directory, { recursive: true, force: true }))
    if (session.tempDirectory && session.tempDirectory !== session.directory) await settleCleanupStep(() => rm(session.tempDirectory!, { recursive: true, force: true }))
  } finally {
    await settleCleanupStep(() => session.confined.release?.() ?? Promise.resolve())
  }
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
