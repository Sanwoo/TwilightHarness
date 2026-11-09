import { useMediaQuery } from './use-media-query'

const serverSnapshot = (): boolean => false

/** Return whether the viewport needs the drawer navigation. */
export const useIsMobile = (): boolean => useMediaQuery('(max-width: 767px)', serverSnapshot)
