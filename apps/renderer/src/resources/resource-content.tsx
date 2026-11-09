import { useState, type ReactElement } from 'react'
import type { ResourceScope, Resource } from '@workspace/contracts'
import { NativeResource } from '../native/native-resource.tsx'
import { BrowserResource } from '../browser/browser-resource.tsx'
import { SubagentConversation } from '../conversation/subagent-conversation.tsx'
import { ForgePanel } from '../forge/forge-panel.tsx'
import { FileResource } from './file-resource.tsx'

/** Render only real resource providers. Files retain their bounded read and image capabilities. */
export const ResourceBody = ({ scope, resource, sourcePath, visible = true }: { scope: ResourceScope; resource: Resource; sourcePath?: string; visible?: boolean }): ReactElement | null => {
  const [opened, setOpened] = useState(visible)
  // Restored, unvisited tabs must not compete with the visible document for conversion capacity.
  if (visible && !opened) setOpened(true)
  if (!visible && !opened) return null
  if (resource.kind === 'native') return <NativeResource scope={scope} visible={visible} />
  if (resource.kind === 'browser') return <BrowserResource scope={scope} visible={visible} owner={resource.id === scope.conversationId ? undefined : resource.id} />
  if (resource.kind === 'forge') return <ForgePanel scope={scope} visible={visible} />
  if (resource.kind === 'subagent') return <SubagentConversation scope={scope} resource={resource} visible={visible} />
  return <FileResource scope={scope} resource={resource} sourcePath={sourcePath} visible={visible} />
}
