import { useMediaQuery } from '@workspace/ui/hooks/use-media-query'

/** Share the workspace breakpoint without unmounting editors or drafts. */
export const useCompactWorkspace = (): boolean => useMediaQuery('(max-width: 900px)')
