import { createContext } from 'react'
import type { ResourceScope } from '@workspace/shared'

export const MarkdownFileContext = createContext<{ scope: ResourceScope; path: string } | null>(null)
