import type { LocalScopeInput } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@workspace/ui/components/dialog'
import { CalendarClock } from 'lucide-react'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { useRef, useState, type ReactElement } from 'react'
import { lazyContent } from '../app/lazy-content.tsx'

const SchedulesContent = lazyContent(async () => ({ default: (await import('./schedules-dialog.tsx')).SchedulesContent }), '日程', {
  fallback: (
    <div role="status" aria-label="正在载入日程…" aria-busy="true" className="flex flex-col gap-4">
      <div className="flex gap-2">
        <Skeleton className="h-8 w-24" />
        <Skeleton className="h-8 w-24" />
      </div>
      <Skeleton className="h-28 w-full" />
    </div>
  ),
})

export const SchedulesButton = ({ scope, projectId, sessionId }: { scope: LocalScopeInput; projectId?: string | undefined; sessionId?: string | undefined }): ReactElement => {
  const [open, setOpen] = useState(false)
  const navigated = useRef(false)
  return (
    <Dialog
      open={open}
      onOpenChange={(value): void => {
        if (value) navigated.current = false
        setOpen(value)
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          <CalendarClock data-icon="inline-start" />
          {sessionId ? '会话日程' : '定时日程'}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[85vh] overflow-y-auto sm:max-w-3xl"
        onCloseAutoFocus={(event): void => {
          if (navigated.current) {
            event.preventDefault()
            document.getElementById('workspace-main')?.focus({ preventScroll: true })
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>定时日程</DialogTitle>
          <DialogDescription>退出或休眠期间不保证准点，也不会唤醒电脑。投递回执仅确认输入已保存，执行结果请查看会话；异常窗口可能重复投递。</DialogDescription>
        </DialogHeader>
        <SchedulesContent
          scope={scope}
          projectId={projectId}
          sessionId={sessionId}
          close={(): void => {
            navigated.current = true
            setOpen(false)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}
