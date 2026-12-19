/**
 * Module: platform/process/process-classify
 * Responsibility: map sandbox runner exit details into stable process status and error results.
 * Boundary: pure classification over explicit runner/exit inputs; no process state.
 */
import type { ProcessResult } from '@workspace/shared/capabilities'
import type { ConfinedProcess } from '../sandbox/sandbox.ts'

/** Classify a finished process using runner failure signatures, cancellation and exit status. */
export const classifyProcess = (runner: ConfinedProcess, code: number | null, stderr: string, error: ProcessResult['error'], reason: string | null): Pick<ProcessResult, 'status' | 'error'> => {
  if (error)
    return {
      status: error.code === 'ENOENT' && runner.runner !== 'unrestricted' ? 'sandbox-unavailable' : 'runner-failed',
      error: { ...error, code: error.code === 'ENOENT' && runner.runner !== 'unrestricted' ? 'SANDBOX_UNAVAILABLE' : error.code },
    }
  const lines = stderr
    .toLowerCase()
    .split('\n')
    .filter((line) => !line.includes('partial enforcement (older landlock abi)'))
  if ((runner.failureExit === undefined || runner.failureExit === code) && lines.some((line) => runner.failureSignatures.some((signature) => line.includes(signature))))
    return { status: 'runner-failed', error: { code: 'SANDBOX_RUNNER_FAILED', message: stderr.slice(-2000) } }
  if (reason) return { status: 'cancelled', error: null }
  if (code === 0) return { status: 'completed', error: null }
  if (runner.denialSignatures.some((signature) => stderr.toLowerCase().includes(signature))) return { status: 'policy-denied', error: { code: 'SANDBOX_POLICY_DENIED', message: stderr.slice(-2000) } }
  return { status: 'failed', error: { code: 'PROCESS_EXIT_FAILED', message: `Program exited with code ${code}` } }
}
