/** Workspace navigation sidebar retained across chat and settings with a small-viewport drawer. */

import type { ReactElement } from 'react'
import { AccessibleSidebar } from '@workspace/ui/composites/sidebar'
import { useLocalView } from '../app/local-state.ts'
import { useSessionSidebarController } from './workspace-sidebar-state.ts'
import { WorkspaceSidebarFooter, WorkspaceSidebarHeaderSection, WorkspaceSidebarProjects } from './workspace-sidebar-parts.tsx'
import { PendingDeleteToasts } from './sessions/pending-delete-toasts.tsx'

/** Keep workspace navigation available across chat and settings, with a drawer on small viewports. */
const SessionSidebar = (): ReactElement => {
  const controller = useSessionSidebarController()
  return (
    <AccessibleSidebar>
      <WorkspaceSidebarHeaderSection controller={controller} />
      <WorkspaceSidebarProjects controller={controller} />
      <WorkspaceSidebarFooter controller={controller} />
      <PendingDeleteToasts />
    </AccessibleSidebar>
  )
}

/** Reset search, dialogs and navigation preferences whenever the profile generation changes. */
export const WorkspaceSidebar = (): ReactElement => {
  const scope = useLocalView((state): string => `${state.snapshot?.scopeId ?? ''}:${state.snapshot?.generation ?? ''}`)
  return <SessionSidebar key={scope} />
}
