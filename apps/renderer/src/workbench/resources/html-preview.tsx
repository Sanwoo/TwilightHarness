import { type Resource, type ResourceContent, type ResourceScope, resourceKey } from '@workspace/shared/resources'
import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { useId, useState, type ReactElement } from 'react'
import type { ActiveHtmlPreview } from './preview-window.ts'
import { PreviewWindowButton, PreviewWindowStatus } from './preview-window.tsx'
import { useHtmlPreviewLifecycle } from './html-preview-lifecycle.ts'

type HtmlContent = Extract<ResourceContent, { kind: 'html' }>

interface HtmlPreviewProps {
  scope: ResourceScope
  resource: Resource
  content: HtmlContent
  onSource: () => void
  retainedActive?: ActiveHtmlPreview | null | undefined
  onActiveChange?: ((entry: ActiveHtmlPreview | null) => void) | undefined
}

/** Authored HTML never mounts inside the privileged workbench document; main opens a separate no-bridge WebContents. */
export const HtmlPreview = (props: HtmlPreviewProps): ReactElement => {
  const [interactive, setInteractive] = useState(false)
  const scopeKey = JSON.stringify(props.scope)
  const identity = resourceKey(props.resource)
  const lifecycleKey = JSON.stringify([scopeKey, identity, props.content.version, interactive])
  return <HtmlPreviewBody key={lifecycleKey} {...props} interactive={interactive} onInteractiveChange={setInteractive} scopeKey={scopeKey} identity={identity} />
}

/** Lifecycle-scoped preview body; remounting on lifecycle key change clears transient status without effect state resets. */
const HtmlPreviewBody = ({
  scope,
  resource,
  content,
  onSource,
  retainedActive,
  onActiveChange,
  interactive,
  onInteractiveChange,
  scopeKey,
  identity,
}: HtmlPreviewProps & {
  interactive: boolean
  onInteractiveChange: (interactive: boolean) => void
  scopeKey: string
  identity: string
}): ReactElement => {
  const interactiveId = useId()
  const { busy, message, open } = useHtmlPreviewLifecycle({ scope, resource, content, identity, scopeKey, interactive, retainedActive, onActiveChange })
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label htmlFor={interactiveId} className="flex min-w-0 items-center gap-2">
          <Checkbox id={interactiveId} checked={interactive} disabled={busy} onCheckedChange={(checked): void => onInteractiveChange(checked === true)} />
          Coding Tools：允许交互预览
        </label>
        <PreviewWindowButton busy={busy} onOpen={(): void => void open()} />
        <Button size="sm" variant="ghost" disabled={busy} onClick={onSource}>
          查看源码
        </Button>
      </div>
      <PreviewWindowStatus className="text-sm">{message || 'HTML 不在主工作台内渲染；预览将在没有 preload 与 window.harness 桥的独立沙箱窗口中打开。'}</PreviewWindowStatus>
    </div>
  )
}
