import { createContext } from 'react'
import type { ResourceScope } from '@workspace/contracts'

export const MarkdownFileContext = createContext<{ scope: ResourceScope; path: string } | null>(null)
