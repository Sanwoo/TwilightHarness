import { useReducer } from 'react'

type MergeUpdate<T> = Partial<T> | ((state: T) => Partial<T>)

/** Merge related component-local fields without creating an external store or persisting transient input. */
export const useMergeState = <T extends object>(initial: () => T): [T, (update: MergeUpdate<T>) => void] => {
  return useReducer((state: T, update: MergeUpdate<T>): T => ({ ...state, ...(typeof update === 'function' ? update(state) : update) }), undefined, initial)
}
