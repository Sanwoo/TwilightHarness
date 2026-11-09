import { createContext } from 'react'
import type { ConversationHistoryRequest } from '@workspace/contracts'

export const HistoryRequestContext = createContext<ConversationHistoryRequest | null>(null)

export const HistoryExpansionContext = createContext<{ taskId: string; messageId: string } | null>(null)
