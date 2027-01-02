/**
 * Module: renderer/workbench/project-settings
 * Responsibility: project settings dialog content hosting access sections and deletion.
 * Boundary: dialog content composes project sections and controllers; workspace mutations stay in sections and state.
 */
import type { ReactElement } from 'react'
import type { LocalProject, LocalSnapshot } from '@workspace/shared/shell'
import { useLocalView } from '../app/local-state.ts'
import { ProjectDangerSection, ProjectGrantSection, ProjectNetworkAllowlistSection, ProjectPermissionSection } from './project-settings-parts.tsx'
import { removeLocalProject } from './project-settings-state.ts'

export type ProjectSettingsContentProps = { project: LocalProject; snapshot: LocalSnapshot; onClose: () => void }

/** Project settings sections rendered inside the workspace dialog shell. */
export const ProjectSettingsContent = ({ project, snapshot, onClose }: ProjectSettingsContentProps): ReactElement => {
  const busy = useLocalView((state) => state.busy)
  const context = { scopeId: snapshot.scopeId, generation: snapshot.generation, expectedRevision: snapshot.revision, projectId: project.id }
  return (
    <>
      <div className="project-settings-panel">
        <ProjectPermissionSection project={project} busy={busy} context={context} />
        <ProjectNetworkAllowlistSection project={project} busy={busy} context={context} />
        <ProjectGrantSection project={project} busy={busy} context={context} />
      </div>
      <footer className="project-settings-footer">
        <ProjectDangerSection busy={busy} onRemove={(): void => removeLocalProject(project, onClose)} />
      </footer>
    </>
  )
}
