import { useReducer } from 'react'

type PanelUpdate<T> = Partial<T> | ((state: T) => Partial<T>)

/** Merge related component-local fields without creating an external store or persisting transient input. */
export const usePanelState = <T extends object>(initial: () => T): [T, (update: PanelUpdate<T>) => void] => {
  return useReducer((state: T, update: PanelUpdate<T>): T => ({ ...state, ...(typeof update === 'function' ? update(state) : update) }), undefined, initial)
}
