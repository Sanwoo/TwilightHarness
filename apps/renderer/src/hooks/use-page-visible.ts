import { useSyncExternalStore } from 'react'

let hostVisible = true
let visibilityOff: (() => void) | undefined
let visibilityEpoch = 0
const visibilityListeners = new Set<() => void>()
export const isPageVisible = (): boolean => hostVisible && document.visibilityState !== 'hidden'
const publishVisibility = (): void => visibilityListeners.forEach((listener) => listener())
const visibility = (notify: () => void): (() => void) => {
  if (!visibilityListeners.size) document.addEventListener('visibilitychange', publishVisibility)
  visibilityListeners.add(notify)
  if (!visibilityOff && window.harness) {
    const epoch = ++visibilityEpoch
    let updated = false
    const accept = (visible: boolean): void => {
      if (hostVisible === visible) return
      hostVisible = visible
      publishVisibility()
    }
    visibilityOff = window.harness.onWindowVisibility((visible) => {
      updated = true
      accept(visible)
    })
    void window.harness.getWindowVisible().then(
      (visible) => {
        if (epoch === visibilityEpoch && !updated) accept(visible)
      },
      () => {},
    )
  }
  return () => {
    visibilityListeners.delete(notify)
    if (!visibilityListeners.size) {
      document.removeEventListener('visibilitychange', publishVisibility)
      visibilityEpoch++
      visibilityOff?.()
      visibilityOff = undefined
    }
  }
}
export const usePageVisible = (): boolean => useSyncExternalStore(visibility, isPageVisible)
