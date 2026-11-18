import { presentedTurnBatchSize } from '@workspace/shared/resources'
import { createContext } from 'react'
import type { ConversationHistoryRequest } from '@workspace/shared'

export const HistoryRequestContext = createContext<ConversationHistoryRequest | null>(null)

export const FileBatchesContext = createContext<ReadonlyMap<string, string[]>>(new Map())
export const presentedFileBatches = (turnIds: string[]): Map<string, string[]> => {
  const ids = [...new Set(turnIds)]
  const batches = new Map<string, string[]>()
  for (let offset = 0; offset < ids.length; offset += presentedTurnBatchSize) {
    const batch = ids.slice(offset, offset + presentedTurnBatchSize)
    batch.forEach((id) => batches.set(id, batch))
  }
  return batches
}
export const HistoryExpansionContext = createContext<{ taskId: string; messageId: string } | null>(null)
