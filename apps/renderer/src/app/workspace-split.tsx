import { useCompactWorkspace } from '../hooks/use-compact-workspace.ts'
import { useLayoutEffect, useRef, type ReactElement, type ReactNode } from 'react'
import { ResizablePanel, ResizablePanelGroup, ResizableHandle, type GroupImperativeHandle } from '@workspace/ui/components/resizable'

/** Keep both surfaces mounted, remember the user's split, and show one pane on narrow screens. */
export const WorkspaceSplit = ({
  open,
  expanded,
  conversation,
  results,
  ratio = 55,
  onRatio,
}: {
  open: boolean
  expanded: boolean
  conversation: ReactNode
  results: ReactNode
  ratio?: number
  onRatio?: (ratio: number) => void
}): ReactElement => {
  const compact = useCompactWorkspace()
  const full = open && (expanded || compact)
  const group = useRef<GroupImperativeHandle>(null)
  useLayoutEffect((): void => {
    group.current?.setLayout(!open ? { conversation: 100, results: 0 } : full ? { conversation: 0, results: 100 } : { conversation: ratio, results: 100 - ratio })
  }, [open, full, ratio])
  return (
    <ResizablePanelGroup
      orientation="horizontal"
      groupRef={group}
      className="workspace-split"
      disabled={!open || full}
      onLayoutChanged={(next, meta): void => {
        if (open && !full && meta.isUserInteraction && next.conversation !== undefined) onRatio?.(Math.min(75, Math.max(25, next.conversation)))
      }}
    >
      <ResizablePanel id="conversation" defaultSize="100%" minSize={full ? '0%' : open ? 320 : '100%'} maxSize={full ? '0%' : '100%'}>
        <div className="workspace-surface" hidden={full}>
          {conversation}
        </div>
      </ResizablePanel>
      <ResizableHandle aria-label="调整对话与资源宽度" className={!open || full ? 'hidden' : 'workspace-resizer'} />
      <ResizablePanel id="results" defaultSize="0%" minSize={!open ? '0%' : full ? '100%' : 300} maxSize={!open ? '0%' : '100%'}>
        <div className="workspace-surface" hidden={!open}>
          {results}
        </div>
      </ResizablePanel>
    </ResizablePanelGroup>
  )
}
