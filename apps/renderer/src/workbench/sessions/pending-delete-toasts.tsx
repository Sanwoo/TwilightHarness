/** Undo and failure notices for deferred session deletion delivered through Sonner. */
import type { ReactElement } from 'react'
import { useAppToasts } from '../../app/use-app-toasts.tsx'
import type { AppToastSpec } from '../../app/app-toast.tsx'
import { dismissPendingDeleteError, undoSessionDelete, usePendingSessionDeletes } from './pending-session-deletes.ts'

const offerToastId = (id: string): string => `session-delete-${id}`
const errorToastId = 'session-delete-error'

/** Keep Sonner toasts synchronized with the eight-second undo store without owning deletion state. */
export const PendingDeleteToasts = (): ReactElement | null => {
  const offers = usePendingSessionDeletes((state) => state.offers)
  const error = usePendingSessionDeletes((state) => state.error)
  const toasts: AppToastSpec[] = [
    ...offers.map((entry): AppToastSpec => ({
      id: offerToastId(entry.id),
      role: 'status',
      tone: 'success',
      message: `已删除会话「${entry.title}」，8 秒内可撤销。`,
      actions: [{ label: '撤销', onClick: () => undoSessionDelete(entry.id) }],
      dismissible: true,
      onDismiss: () => undoSessionDelete(entry.id),
    })),
    ...(error
      ? [
          {
            id: errorToastId,
            role: 'alert' as const,
            message: error,
            actions: [{ label: '关闭', variant: 'ghost' as const, onClick: dismissPendingDeleteError }],
            dismissible: true,
            onDismiss: dismissPendingDeleteError,
          },
        ]
      : []),
  ]
  useAppToasts(toasts)
  return null
}
