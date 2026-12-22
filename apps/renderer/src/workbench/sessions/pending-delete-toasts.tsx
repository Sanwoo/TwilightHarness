/** Undo and failure notices for deferred session deletion. */
import type { ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import { dismissPendingDeleteError, undoSessionDelete, usePendingSessionDeletes } from './pending-session-deletes.ts'

/** Render the eight-second undo offer and any rejected delete failure outside the session list. */
export const PendingDeleteToasts = (): ReactElement | null => {
  const offers = usePendingSessionDeletes((state) => state.offers)
  const error = usePendingSessionDeletes((state) => state.error)
  if (!offers.length && !error) return null
  return (
    <div className="session-delete-toasts">
      {offers.map((entry) => (
        <div key={entry.id} role="status" className="session-delete-toast">
          <span>已删除会话「{entry.title}」，8 秒内可撤销。</span>
          <Button type="button" variant="link" size="sm" onClick={(): void => undoSessionDelete(entry.id)}>
            撤销
          </Button>
        </div>
      ))}
      {error ? (
        <div role="alert" className="session-delete-toast">
          <span>{error}</span>
          <Button type="button" variant="link" size="sm" onClick={dismissPendingDeleteError}>
            关闭
          </Button>
        </div>
      ) : null}
    </div>
  )
}
