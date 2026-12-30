/** Workspace navigation sidebar retained across chat and settings with a small-viewport drawer. */

import { useEffect, type ComponentType, type ReactElement } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@workspace/ui/components/dialog'
import { AccessibleSidebar } from '@workspace/ui/composites/sidebar'
import { lazyContent } from '../app/lazy-content.tsx'
import { useLocalView } from '../app/local-state.ts'
import { useDialogReturnFocus } from '../hooks/use-dialog-return-focus.ts'
import { useSessionSidebarController } from './workspace-sidebar-state.ts'
import { WorkspaceSidebarFooter, WorkspaceSidebarHeaderSection, WorkspaceSidebarProjects } from './workspace-sidebar-parts.tsx'
import type { ProjectSettingsContentProps } from './project-settings.tsx'
import { PendingDeleteToasts } from './sessions/pending-delete-toasts.tsx'

const ProjectSettingsContent = lazyContent(async () => ({ default: (await import('./project-settings.tsx')).ProjectSettingsContent }), '项目设置')

type WorkspaceSidebarProps = { projectSettingsContent?: ComponentType<ProjectSettingsContentProps> | undefined }

const ProjectSettingsDialog = ({ projectId, onClose, content: Content }: { projectId: string; onClose: () => void; content: ComponentType<ProjectSettingsContentProps> }): ReactElement | null => {
  const snapshot = useLocalView((state) => state.snapshot)
  const project = snapshot?.projects.find((row) => row.id === projectId)
  const focus = useDialogReturnFocus()
  useEffect((): void => {
    if (!project) onClose()
  }, [project, onClose])
  if (!project || !snapshot) return null
  return (
    <Dialog
      open
      onOpenChange={(open): void => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl" {...focus}>
        <DialogHeader>
          <DialogTitle>项目设置 · {project.name}</DialogTitle>
          <DialogDescription>{project.folder ? `${project.folder.path} · 已授权` : '尚未关联项目文件夹'}</DialogDescription>
        </DialogHeader>
        <Content project={project} snapshot={snapshot} onClose={onClose} />
      </DialogContent>
    </Dialog>
  )
}

/** Keep workspace navigation available across chat and settings, with a drawer on small viewports. */
const SessionSidebar = ({ projectSettingsContent }: WorkspaceSidebarProps): ReactElement => {
  const controller = useSessionSidebarController()
  const Content = projectSettingsContent ?? ProjectSettingsContent
  return (
    <>
      <AccessibleSidebar>
        <WorkspaceSidebarHeaderSection controller={controller} />
        <WorkspaceSidebarProjects controller={controller} />
        <WorkspaceSidebarFooter controller={controller} />
        <PendingDeleteToasts />
      </AccessibleSidebar>
      {controller.projectSettingsId ? <ProjectSettingsDialog projectId={controller.projectSettingsId} onClose={(): void => controller.setProjectSettingsId(null)} content={Content} /> : null}
    </>
  )
}

/** Reset search, dialogs and navigation preferences whenever the profile generation changes. */
export const WorkspaceSidebar = ({ projectSettingsContent }: WorkspaceSidebarProps = {}): ReactElement => {
  const scope = useLocalView((state): string => `${state.snapshot?.scopeId ?? ''}:${state.snapshot?.generation ?? ''}`)
  return <SessionSidebar key={scope} projectSettingsContent={projectSettingsContent} />
}
