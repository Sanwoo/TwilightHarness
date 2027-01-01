'use client'

import { Check, Circle, CircleAlert, CircleX, LoaderCircle } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'
import { cn } from '@workspace/ui/lib/utils'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './collapsible'

/** Semantic status vocabulary shared by trace rows and their status chips. */
type TraceStatusKind = 'pending' | 'running' | 'success' | 'error' | 'cancelled'

const statusLabels: Record<TraceStatusKind, string> = {
  pending: '等待中',
  running: '进行中',
  success: '已完成',
  error: '失败',
  cancelled: '已取消',
}

const DefaultStatusIcon = ({ status }: { status: TraceStatusKind }): ReactNode =>
  status === 'success' ? (
    <Check />
  ) : status === 'running' ? (
    <LoaderCircle className="motion-safe:animate-spin" />
  ) : status === 'error' ? (
    <CircleAlert />
  ) : status === 'cancelled' ? (
    <CircleX />
  ) : (
    <Circle />
  )

/** Ordered list for tool calls, steps, todos, subagents and other process rows. */
function Trace({ className, ...props }: ComponentProps<'ol'>) {
  return <ol data-slot="trace" className={cn('trace m-0 flex list-none flex-col gap-2 p-0', className)} {...props} />
}

/** One trace row carrying a data-status value for styling and tests. */
function TraceLine({ className, status = 'pending', ...props }: ComponentProps<'li'> & { status?: TraceStatusKind | undefined }) {
  return <li data-slot="trace-line" data-status={status} className={cn('trace-line flex min-w-0 items-start gap-2', className)} {...props} />
}

/** Status icon cell for a trace row; callers may override the default glyph. */
function TraceIcon({ className, status = 'pending', children, ...props }: ComponentProps<'span'> & { status?: TraceStatusKind | undefined }) {
  return (
    <span
      data-slot="trace-icon"
      data-status={status}
      aria-hidden="true"
      className={cn('trace-icon text-muted-foreground mt-0.5 flex size-4 shrink-0 items-center justify-center [&_svg]:size-4', className)}
      {...props}
    >
      {children ?? <DefaultStatusIcon status={status} />}
    </span>
  )
}

/** Primary label of a trace row. */
function TraceTitle({ className, ...props }: ComponentProps<'span'>) {
  return <span data-slot="trace-title" className={cn('min-w-0 text-sm font-medium break-words', className)} {...props} />
}

/** Secondary detail or metadata below a trace title. */
function TraceDescription({ className, ...props }: ComponentProps<'p'>) {
  return <p data-slot="trace-description" className={cn('text-muted-foreground m-0 mt-1 min-w-0 text-xs break-words', className)} {...props} />
}

/** Compact status chip using the shared trace status vocabulary. */
function TraceStatus({ className, status = 'pending', children, ...props }: ComponentProps<'span'> & { status?: TraceStatusKind | undefined }) {
  return (
    <span data-slot="trace-status" data-status={status} className={cn('trace-status shrink-0 rounded-full px-2 py-0.5 text-xs', className)} {...props}>
      {children ?? statusLabels[status]}
    </span>
  )
}

/** Collapsible wrapper for a trace row whose details load on demand. */
function TraceCollapsible({ className, ...props }: ComponentProps<typeof Collapsible>) {
  return <Collapsible data-slot="trace-collapsible" className={cn('trace-collapsible min-w-0', className)} {...props} />
}

/** Trigger button for a trace collapsible; supports `asChild` to reuse Button. */
function TraceCollapsibleTrigger({ className, ...props }: ComponentProps<typeof CollapsibleTrigger>) {
  return <CollapsibleTrigger data-slot="trace-collapsible-trigger" className={cn('trace-collapsible-trigger', className)} {...props} />
}

/** Details region of a trace collapsible. */
function TraceCollapsibleContent({ className, ...props }: ComponentProps<typeof CollapsibleContent>) {
  return <CollapsibleContent data-slot="trace-collapsible-content" className={cn('trace-collapsible-content min-w-0', className)} {...props} />
}

export { Trace, TraceLine, TraceIcon, TraceTitle, TraceDescription, TraceStatus, TraceCollapsible, TraceCollapsibleTrigger, TraceCollapsibleContent }
export type { TraceStatusKind }
