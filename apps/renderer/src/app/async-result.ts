/**
 * Module: renderer/app/async-result
 * Responsibility: isolate async try/catch boundaries outside React Compiler-compiled components and hooks.
 * Boundary: converts a promise rejection into a discriminated outcome without owning UI state.
 */
export type AsyncOutcome<T> = { ok: true; value: T } | { ok: false; error: unknown }

export const settleAsync = async <T>(operation: () => Promise<T>): Promise<AsyncOutcome<T>> => {
  try {
    return { ok: true, value: await operation() }
  } catch (error: unknown) {
    return { ok: false, error }
  }
}
