import { forgeReferenceUrl, type ForgeAction, type ForgeView } from '@workspace/shared/capabilities'

import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@workspace/ui/components/dialog'
import type { ReactElement } from 'react'
import { useDialogReturnFocus } from '../../hooks/use-dialog-return-focus.ts'
import { methodNames } from './forge-labels.ts'

/** Confirm one explicit GitHub side effect against the current binding/head. */
export const ForgeConfirmDialog = ({
  confirm,
  binding,
  snapshot,
  busy,
  onClose,
  onConfirm,
}: {
  confirm: ForgeAction | null
  binding?: ForgeView['binding'] | undefined
  snapshot?: ForgeView['snapshot'] | undefined
  busy: boolean
  onClose: () => void
  onConfirm: (input: ForgeAction) => void
}): ReactElement => {
  const focus = useDialogReturnFocus()
  return (
    <Dialog
      open={!!confirm}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent {...focus}>
        <DialogHeader>
          <DialogTitle>{confirm?.action === 'merge' ? '确认合并 PR' : '确认标记 Ready'}</DialogTitle>
          <DialogDescription>此操作将立即修改 GitHub 上的 PR。</DialogDescription>
        </DialogHeader>
        <p className="text-sm break-all">{binding?.ref ? forgeReferenceUrl(binding.ref) : ''}</p>
        <p className="text-xs break-all">Expected head：{confirm?.headSha}</p>
        {confirm?.method ? <p>合并方法：{methodNames[confirm.method]}</p> : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button
            disabled={busy || confirm?.bindingId !== binding?.id || confirm?.headSha !== snapshot?.headSha}
            onClick={() => {
              const input = confirm
              if (!input) return
              onClose()
              onConfirm(input)
            }}
          >
            确认执行一次
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
