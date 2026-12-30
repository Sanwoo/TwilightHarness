import { lazyContent } from '../../app/lazy-content.tsx'
import { useRef, type ReactElement } from 'react'
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { TaskViewRow } from '@workspace/shared/tasks'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@workspace/ui/components/dialog'

const ExecutionInspectorContent = lazyContent(async () => ({ default: (await import('./execution-inspector-content.tsx')).ExecutionInspectorContent }), '执行详情', {
  fallback: (
    <div role="status" aria-label="正在载入执行详情…" aria-busy="true" className="inspector-tabs flex flex-col gap-4">
      <div className="flex gap-2" aria-hidden="true">
        <Skeleton className="h-8 w-16 rounded-md" />
        <Skeleton className="h-8 w-24 rounded-md" />
        <Skeleton className="h-8 w-24 rounded-md" />
      </div>
      <div className="grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)] gap-x-4 gap-y-3" aria-hidden="true">
        <Skeleton className="h-4 w-16" />
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-4 w-16" />
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-4 w-20" />
        <Skeleton className="h-4 w-44" />
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-4 w-36" />
      </div>
      <Skeleton className="h-16 w-full rounded-md" aria-hidden="true" />
    </div>
  ),
})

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
