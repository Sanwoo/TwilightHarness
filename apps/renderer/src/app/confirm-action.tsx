import { useDialogReturnFocus } from '../hooks/use-dialog-return-focus.ts'
import type { ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@workspace/ui/components/dialog'

export const ConfirmAction = ({
  title,
  confirm,
  cancel = '取消',
  onConfirm,
  onCancel,
}: {
  title: string
  confirm: string
  cancel?: string
  onConfirm: () => void
  onCancel: () => void
}): ReactElement => {
  const focus = useDialogReturnFocus()
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel()
      }}
    >
      <DialogContent {...focus} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            {cancel}
          </Button>
          <Button type="button" onClick={onConfirm}>
            {confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
