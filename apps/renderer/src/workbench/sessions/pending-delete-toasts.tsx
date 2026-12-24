/** Undo and failure notices for deferred session deletion delivered through Sonner. */
import { useEffect, useRef, type ReactElement, type RefObject } from 'react'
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

const useOfferToasts = (offers: readonly SessionEntry[], visibleRef: RefObject<Set<string>>): void => {
  useEffect(() => {
    const visible = visibleRef.current
    const current = new Set(offers.map((entry) => entry.id))
    for (const id of [...visible]) {
      if (current.has(id)) continue
      visible.delete(id)
      toast.dismiss(offerToastId(id))
    }
    for (const entry of offers) {
      if (visible.has(entry.id)) continue
      visible.add(entry.id)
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
  }, [offers, visibleRef])
}

const useErrorToast = (error: string, errorVisibleRef: RefObject<boolean>): void => {
  useEffect(() => {
    if (!error) {
      if (!errorVisibleRef.current) return
      errorVisibleRef.current = false
      toast.dismiss(errorToastId)
      return
    }
    errorVisibleRef.current = true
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
  }, [error, errorVisibleRef])
}

const useToastCleanup = (visibleOffersRef: RefObject<Set<string>>, errorVisibleRef: RefObject<boolean>): void => {
  useEffect(
    () => (): void => {
      const visibleOffers = visibleOffersRef.current
      for (const id of visibleOffers) toast.dismiss(offerToastId(id))
      visibleOffers.clear()
      if (errorVisibleRef.current) {
        errorVisibleRef.current = false
        toast.dismiss(errorToastId)
      }
    },
    [visibleOffersRef, errorVisibleRef],
  )
}

/** Keep Sonner toasts synchronized with the eight-second undo store without owning deletion state. */
export const PendingDeleteToasts = (): ReactElement | null => {
  const offers = usePendingSessionDeletes((state) => state.offers)
  const error = usePendingSessionDeletes((state) => state.error)
  const visibleOffersRef = useRef(new Set<string>())
  const errorVisibleRef = useRef(false)
  useOfferToasts(offers, visibleOffersRef)
  useErrorToast(error, errorVisibleRef)
  useToastCleanup(visibleOffersRef, errorVisibleRef)
  return null
}
