import type { ReactElement } from 'react'
import { cn } from '@workspace/ui/lib/utils'
import { GripVerticalIcon } from 'lucide-react'
import * as ResizablePrimitive from 'react-resizable-panels'

/** Arrange accessible, keyboard-resizable panels along the requested orientation. */
function ResizablePanelGroup({ className, ...props }: ResizablePrimitive.GroupProps): ReactElement {
  return <ResizablePrimitive.Group data-slot="resizable-panel-group" className={cn('flex h-full w-full aria-[orientation=vertical]:flex-col', className)} {...props} />
}

/** Retain a panel’s content while its controlled size changes. */
function ResizablePanel({ ...props }: ResizablePrimitive.PanelProps): ReactElement {
  return <ResizablePrimitive.Panel data-slot="resizable-panel" {...props} />
}

/** Expose the separator with an optional grip and the registry focus treatment. */
function ResizableHandle({
  withHandle,
  className,
  ...props
}: ResizablePrimitive.SeparatorProps & {
  withHandle?: boolean
}): ReactElement {
  return (
    <ResizablePrimitive.Separator
      data-slot="resizable-handle"
      className={cn(
        'bg-border focus-visible:ring-ring relative flex w-px items-center justify-center after:absolute after:inset-y-0 after:left-1/2 after:w-1 after:-translate-x-1/2 focus-visible:ring-1 focus-visible:ring-offset-1 focus-visible:outline-hidden aria-[orientation=horizontal]:h-px aria-[orientation=horizontal]:w-full aria-[orientation=horizontal]:after:left-0 aria-[orientation=horizontal]:after:h-1 aria-[orientation=horizontal]:after:w-full aria-[orientation=horizontal]:after:translate-x-0 aria-[orientation=horizontal]:after:-translate-y-1/2 [&[aria-orientation=horizontal]>div]:rotate-90',
        className,
      )}
      {...props}
    >
      {withHandle && (
        <div className="bg-border z-10 flex h-4 w-3 items-center justify-center rounded-xs border">
          <GripVerticalIcon className="size-2.5" />
        </div>
      )}
    </ResizablePrimitive.Separator>
  )
}

export { ResizableHandle, ResizablePanel, ResizablePanelGroup }

export type { GroupImperativeHandle, Layout } from 'react-resizable-panels'
