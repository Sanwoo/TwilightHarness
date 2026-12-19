import { lazyContent } from '../../app/lazy-content.tsx'
import { useRef, type ReactElement } from 'react'
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { TaskViewRow } from '@workspace/shared/tasks'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@workspace/ui/components/dialog'

const ExecutionInspectorContent = lazyContent(async () => ({ default: (await import('./execution-inspector-content.tsx')).ExecutionInspectorContent }), '执行详情')

/** Keep execution facts  in a separate inspector boundary. */
export const ExecutionInspector = ({
  row,
  scope,
  open,
  onOpenChange,
}: {
  row: TaskViewRow
  scope: LocalScopeInput

  open: boolean
  onOpenChange: (open: boolean) => void
}): ReactElement => {
  const heading = useRef<HTMLHeadingElement>(null)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="execution-inspector sm:max-w-3xl"
        onOpenAutoFocus={(event): void => {
          event.preventDefault()
          heading.current?.focus()
        }}
        onCloseAutoFocus={(event): void => {
          event.preventDefault()
          document.getElementById('execution-details-trigger')?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle ref={heading} tabIndex={-1}>
            执行详情
          </DialogTitle>
          <DialogDescription>查看实际用量、执行设备、技能与工具</DialogDescription>
        </DialogHeader>
        <ExecutionInspectorContent scope={scope} row={row} />
      </DialogContent>
    </Dialog>
  )
}
