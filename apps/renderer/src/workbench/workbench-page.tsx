/** Workspace home page retaining the current task projection while resources open on demand. */

import type { ReactElement } from 'react'
import { lazyContent } from '../app/lazy-content.tsx'
import { ResourceWorkspaceSkeleton } from './workbench-skeletons.tsx'
import { useHomePageController } from './workbench-page-state.ts'
import { HomeConversationPane, HomePageAlerts, HomePageToolbar } from './workbench-page-parts.tsx'

const ResourceWorkspaces = lazyContent(async () => ({ default: (await import('./resources/resource-workspace.tsx')).ResourceWorkspaces }), '资源工作区', {
  fallback: <ResourceWorkspaceSkeleton />,
})

/** Center the conversation and reveal resources on demand without losing the current task projection. */
export const HomePage = (): ReactElement => {
  const controller = useHomePageController()
  return (
    <div className="workspace">
      <HomePageToolbar controller={controller} />
      <HomePageAlerts controller={controller} />
      <div className="workspace-body" data-results-open={controller.resultsOpen}>
        <HomeConversationPane controller={controller} />
        {controller.resourcesVisited ? <ResourceWorkspaces selected={controller.sessionKey} visible={controller.resultsOpen} /> : null}
      </div>
    </div>
  )
}
