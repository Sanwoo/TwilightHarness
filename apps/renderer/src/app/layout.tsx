import type { ReactElement } from 'react'
import { Outlet } from 'react-router'
import { SidebarProvider, SidebarInset } from '@workspace/ui/components/sidebar'
import { WorkspaceSidebar } from './workspace-sidebar.tsx'
import { WelcomeDialog } from './welcome-dialog.tsx'
import { ProjectDialog } from './project-dialog.tsx'
import { useSessionObserver } from '../sessions/session-observer.ts'

/** Share navigation and profile observation while routes own their independent content surfaces. */
export const AppLayout = (): ReactElement => {
  useSessionObserver()
  return (
    <SidebarProvider className="app-shell">
      <a
        className="skip-link"
        href="#/"
        onClick={(event): void => {
          event.preventDefault()
          document.getElementById('workspace-main')?.focus()
        }}
      >
        跳至主要内容
      </a>
      <WorkspaceSidebar />
      <SidebarInset id="workspace-main" tabIndex={-1}>
        <Outlet />
      </SidebarInset>
      <WelcomeDialog />
      <ProjectDialog />
    </SidebarProvider>
  )
}
