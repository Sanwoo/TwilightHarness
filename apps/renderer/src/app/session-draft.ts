import { create } from 'zustand'
import type { LocalScopeInput } from '@workspace/shared/shell'

const editorCallbacks = new Set<() => void>()
let epoch = 0
const currentEpoch = (): number => epoch

/** Profile changes retire both retained input and callbacks from the previous runtime. */
export const clearSessionDrafts = (): void => {
  epoch++
  editorCallbacks.forEach((clear) => clear())
}

export interface Draft<T> {
  value: T
  edited: boolean
  change: (update: Partial<T> | ((current: T) => Partial<T>)) => void
  reset: (expected?: T) => void
}

/** Each editor keeps its own typed values; only explicit edits allocate retained state. */
export const createSessionDraft = <T extends object>(): {
  useDraft: (scope: LocalScopeInput | null | undefined, identity: string, initial: T) => Draft<T>
} => {
  const useEntries = create<Record<string, T>>(() => ({}))
  editorCallbacks.add(() => useEntries.setState({}, true))
  const useDraft = (scope: LocalScopeInput | null | undefined, identity: string, initial: T): Draft<T> => {
    const key = JSON.stringify([scope?.scopeId, scope?.generation, identity])
    const saved = useEntries((state) => state[key])
    const ownedEpoch = currentEpoch()
    return {
      value: saved ?? initial,
      edited: saved !== undefined,
      change: (update): void => {
        if (ownedEpoch !== currentEpoch()) return
        useEntries.setState((state) => {
          const current = state[key] ?? initial
          return { [key]: { ...current, ...(typeof update === 'function' ? update(current) : update) } }
        })
      },
      reset: (expected): void => {
        if (ownedEpoch !== currentEpoch() || (expected && useEntries.getState()[key] !== expected)) return
        const entries = { ...useEntries.getState() }
        delete entries[key]
        useEntries.setState(entries, true)
      },
    }
  }
  return { useDraft }
}
