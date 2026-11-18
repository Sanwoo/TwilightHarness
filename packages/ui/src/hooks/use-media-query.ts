import { useCallback, useSyncExternalStore } from 'react'

/** Preserve the caller's server snapshot policy while observing a browser media query. */
export const useMediaQuery = (query: string, getServerSnapshot?: () => boolean): boolean => {
  const subscribe = useCallback(
    (notify: () => void): (() => void) => {
      const media = window.matchMedia(query)
      media.addEventListener('change', notify)
      return () => media.removeEventListener('change', notify)
    },
    [query],
  )
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, getServerSnapshot)
}
