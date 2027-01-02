/**
 * Module: platform/sandbox/sandbox-temp-roots
 * Responsibility: create, reference-count and reclaim per-domain sandbox temp roots.
 * Boundary: temp directory bookkeeping only; session lifetime policy stays with the session manager.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProcessPolicy } from '@workspace/shared/capabilities'
import { sandboxSessionKey } from './sandbox-policy.ts'
import type { SandboxState } from './sandbox-session-types.ts'

/** Best-effort bounded directory removal; cleanup failures never block session teardown or close. */
export const removeDirectorySafely = async (path: string): Promise<void> => {
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      rm(path, { recursive: true, force: true }).catch((): void => {}),
      new Promise<void>((resolve): void => {
        timer = setTimeout(resolve, 10_000)
        timer.unref?.()
      }),
    ])
  } catch {
    // Cleanup is best-effort and must not reject callers.
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export const tempRootFor = (state: SandboxState, policy: ProcessPolicy): Promise<string> => {
  const key = sandboxSessionKey(policy)
  const existing = state.tempRoots.get(key)
  if (existing) return existing
  const created = mkdtemp(join(state.tempRootBase, 'TwilightHarness-sandbox-'))
  state.tempRoots.set(key, created)
  void created.catch((): void => {
    if (state.tempRoots.get(key) === created) state.tempRoots.delete(key)
  })
  return created
}

export const retainTempRoot = (state: SandboxState, key: string): void => {
  state.tempRootUses.set(key, (state.tempRootUses.get(key) ?? 0) + 1)
}

export const releaseTempRoot = (state: SandboxState, key: string): void => {
  const next = (state.tempRootUses.get(key) ?? 0) - 1
  if (next > 0) state.tempRootUses.set(key, next)
  else state.tempRootUses.delete(key)
}

/** Remove a domain's temp root only when no active session or in-flight confinement still uses it. */
export const removeTempRootIfIdle = async (state: SandboxState, key: string): Promise<void> => {
  if (!key || state.sessions.has(key) || (state.tempRootUses.get(key) ?? 0) > 0) return
  const root = state.tempRoots.get(key)
  if (!root) return
  state.tempRoots.delete(key)
  const path = await root.catch((): undefined => undefined)
  if (path) await removeDirectorySafely(path)
}

export const removeRoot = async (root: Promise<string>): Promise<void> => {
  const path = await root.catch((): undefined => undefined)
  if (path) await removeDirectorySafely(path)
}
