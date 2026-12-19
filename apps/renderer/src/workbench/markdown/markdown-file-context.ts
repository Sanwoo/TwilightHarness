import { createContext } from 'react'
import type { ResourceScope } from '@workspace/shared/resources'

export const MarkdownFileContext = createContext<{ scope: ResourceScope; path: string } | null>(null)
