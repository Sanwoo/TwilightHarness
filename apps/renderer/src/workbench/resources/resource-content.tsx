import { ReadingVisibility } from '../../hooks/reading-visibility.ts'
import { ContentBoundary } from '../../app/content-boundary.tsx'
import { lazyContent } from '../../app/lazy-content.tsx'
import { useState, type ReactElement } from 'react'
import { Skeleton } from '@workspace/ui/components/skeleton'
import type { ResourceScope, Resource } from '@workspace/shared/resources'
import { ResourcePreview } from './resource-preview.tsx'

const fallback = (
  <div role="status" aria-label="正在载入资源…" aria-busy="true" className="flex flex-col gap-3">
    <Skeleton className="h-6 w-40" />
    <Skeleton className="h-32 w-full" />
  </div>
)
const NativeResource = lazyContent(async () => ({ default: (await import('./native-resource.tsx')).NativeResource }), '资源', { fallback })
const BrowserResource = lazyContent(async () => ({ default: (await import('./browser-resource.tsx')).BrowserResource }), '资源', { fallback })
const ForgePanel = lazyContent(async () => ({ default: (await import('./forge-panel.tsx')).ForgePanel }), '资源', { fallback })
const SubagentConversation = lazyContent(async () => ({ default: (await import('../conversation/subagent-conversation.tsx')).SubagentConversation }), '资源', { fallback })

/** Render only real resource providers. Files retain their bounded read and image capabilities. */
export const ResourceBody = ({
  scope,
  resource,
  sourcePath,
  visible: visibleInput,
}: {
  scope: ResourceScope
  resource: Resource
  sourcePath?: string | undefined
  visible?: boolean
}): ReactElement | null => {
  const visible = visibleInput === undefined ? true : visibleInput
  const [opened, setOpened] = useState(visible)
  // Restored, unvisited tabs must not compete with the visible document for conversion capacity.
  if (visible && !opened) setOpened(true)
  if (!visible && !opened) return null
  return (
    <ReadingVisibility value={visible}>
      <ContentBoundary>
        {resource.kind === 'native' ? (
          <NativeResource scope={scope} visible={visible} />
        ) : resource.kind === 'browser' ? (
          <BrowserResource scope={scope} visible={visible} owner={resource.id === scope.conversationId ? undefined : resource.id} />
        ) : resource.kind === 'forge' ? (
          <ForgePanel scope={scope} visible={visible} />
        ) : resource.kind === 'subagent' ? (
          <SubagentConversation scope={scope} resource={resource} visible={visible} />
        ) : (
          <ResourcePreview scope={scope} resource={resource} sourcePath={sourcePath} visible={visible} />
        )}
      </ContentBoundary>
    </ReadingVisibility>
  )
}
