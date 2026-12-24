/** Undo and failure notices for deferred session deletion delivered through Sonner. */
import { useEffect, useRef, type ReactElement } from 'react'
import { toast } from 'sonner'
import type { SessionEntry } from '@workspace/shared/sessions'
import { Button } from '@workspace/ui/components/button'
import { dismissPendingDeleteError, undoSessionDelete, usePendingSessionDeletes } from './pending-session-deletes.ts'

const offerToastId = (id: string): string => `session-delete-${id}`
const errorToastId = 'session-delete-error'

const DeleteOfferToast = ({ entry, onUndo }: { entry: SessionEntry; onUndo: () => void }): ReactElement => (
  <div role="status" className="session-delete-toast">
    <span>已删除会话「{entry.title}」，8 秒内可撤销。</span>
    <Button type="button" variant="link" size="sm" onClick={onUndo}>
      撤销
    </Button>
  </div>
)

const DeleteErrorToast = ({ error, onClose }: { error: string; onClose: () => void }): ReactElement => (
  <div role="alert" className="session-delete-toast">
    <span>{error}</span>
    <Button type="button" variant="link" size="sm" onClick={onClose}>
      关闭
    </Button>
  </div>
)

/** Keep Sonner toasts synchronized with the eight-second undo store without owning deletion state. */
export const PendingDeleteToasts = (): ReactElement | null => {
  const offers = usePendingSessionDeletes((state) => state.offers)
  const error = usePendingSessionDeletes((state) => state.error)
  const visibleOffers = useRef(new Set<string>())
  const errorVisible = useRef(false)

  useEffect(() => {
    const current = new Set(offers.map((entry) => entry.id))
    for (const id of [...visibleOffers.current]) {
      if (current.has(id)) continue
      visibleOffers.current.delete(id)
      toast.dismiss(offerToastId(id))
    }
    for (const entry of offers) {
      if (visibleOffers.current.has(entry.id)) continue
      visibleOffers.current.add(entry.id)
      toast.custom(
        (toastId) => (
          <DeleteOfferToast
            entry={entry}
            onUndo={(): void => {
              undoSessionDelete(entry.id)
              toast.dismiss(toastId)
            }}
          />
        ),
        {
          id: offerToastId(entry.id),
          duration: Infinity,
        },
      )
    }
  }, [offers])

  useEffect(() => {
    if (!error) {
      if (!errorVisible.current) return
      errorVisible.current = false
      toast.dismiss(errorToastId)
      return
    }
    errorVisible.current = true
    toast.custom(
      (toastId) => (
        <DeleteErrorToast
          error={error}
          onClose={(): void => {
            dismissPendingDeleteError()
            toast.dismiss(toastId)
          }}
        />
      ),
      { id: errorToastId, duration: Infinity },
    )
  }, [error])

  useEffect(
    () => (): void => {
      for (const id of visibleOffers.current) toast.dismiss(offerToastId(id))
      visibleOffers.current.clear()
      if (errorVisible.current) {
        errorVisible.current = false
        toast.dismiss(errorToastId)
      }
    },
    [],
  )

  return null
}
