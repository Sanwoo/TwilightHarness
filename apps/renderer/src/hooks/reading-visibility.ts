import { createContext, useContext } from 'react'
import { usePageVisible } from './use-page-visible.ts'

export const ReadingVisibility = createContext(true)

/** A retained panel can pause reads without disposing its content or reading position. */
export const useReadingVisible = (): boolean => {
  const panel = useContext(ReadingVisibility)
  const page = usePageVisible()
  return panel && page
}
