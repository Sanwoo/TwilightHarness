import { useRef } from 'react'

/** Multiple external openers share a dialog; restore the actual opener rather than a fixed button. */
export const useDialogReturnFocus = (): { onOpenAutoFocus: () => void; onCloseAutoFocus: (event: Event) => void } => {
  const trigger = useRef<HTMLElement | null>(null)
  return {
    onOpenAutoFocus: (): void => {
      trigger.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
    },
    onCloseAutoFocus: (event): void => {
      const target =
        trigger.current?.isConnected &&
        trigger.current.getClientRects().length &&
        !trigger.current.closest('[data-slot="sidebar"][data-mobile="true"], [data-slot="dialog-content"][data-state="closed"], [data-slot="sheet-content"][data-state="closed"], [inert]')
          ? trigger.current
          : document.getElementById('workspace-main')
      if (!target) return
      event.preventDefault()
      target.focus({ preventScroll: true })
    },
  }
}
