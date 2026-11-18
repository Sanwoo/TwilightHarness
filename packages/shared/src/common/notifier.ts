export interface ChangeNotifier {
  subscribe: (listener: () => void) => () => void
  notify: () => void
  clear: () => void
}

/** Notify synchronously in Set order, preserving listener deduplication and error propagation. */
export const createChangeNotifier = (): ChangeNotifier => {
  const listeners = new Set<() => void>()
  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return (): void => {
        listeners.delete(listener)
      }
    },
    notify: () => listeners.forEach((listener) => listener()),
    clear: () => listeners.clear(),
  }
}
