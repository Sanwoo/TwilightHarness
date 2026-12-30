import { useDialogReturnFocus } from '../hooks/use-dialog-return-focus.ts'
import type { ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@workspace/ui/components/dialog'

export const ConfirmAction = ({
  title,
  confirm,
  cancel: cancelInput,
  pending: pendingInput,
  onConfirm,
  onCancel,
}: {
  title: string
  confirm: string
  cancel?: string
  pending?: boolean
  onConfirm: () => void
  onCancel: () => void
}): ReactElement => {
  const cancel = cancelInput === undefined ? '取消' : cancelInput
  const pending = pendingInput === true
  const focus = useDialogReturnFocus()
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onCancel()
      }}
    >
      <DialogContent {...focus} showCloseButton={!pending} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
            {cancel}
          </Button>
          <Button type="button" disabled={pending} aria-busy={pending} onClick={onConfirm}>
            {confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
