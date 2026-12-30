/**
 * Module: renderer/workbench/project-settings
 * Responsibility: project settings dialog content hosting permissions, grants, files, drafts and deletion.
 * Boundary: dialog content composes project sections and controllers; workspace mutations stay in sections and state.
 */
import type { ReactElement } from 'react'
import type { LocalProject, LocalSnapshot } from '@workspace/shared/shell'
import { useLocalView } from '../app/local-state.ts'
import { SettingsDetails } from '../settings/settings-details.tsx'
import { ProjectDangerSection, ProjectDraftControls, ProjectDraftField, ProjectFileSection, ProjectGrantSection, ProjectPermissionSection } from './project-settings-parts.tsx'
import { removeLocalProject, useProjectDraftController } from './project-settings-state.ts'

export type ProjectSettingsContentProps = { project: LocalProject; snapshot: LocalSnapshot; onClose: () => void }

/** Project settings sections rendered inside the workspace dialog shell. */
export const ProjectSettingsContent = ({ project, snapshot, onClose }: ProjectSettingsContentProps): ReactElement => {
  const busy = useLocalView((state) => state.busy)
  const error = useLocalView((state) => state.error)
  const { reading, draft, conflict, context, saveDraft } = useProjectDraftController(project, snapshot)
  return (
    <section aria-label={`项目 ${project.name}`} className="settings-view">
      <ProjectPermissionSection project={project} busy={busy} context={context} />
      <ProjectGrantSection project={project} busy={busy} context={context} />
      <ProjectFileSection files={project.files} />
      <SettingsDetails summary="项目草稿">
        <ProjectDraftField project={project} draft={draft} reading={reading} busy={busy} />
        <ProjectDraftControls project={project} draft={draft} reading={reading} busy={busy} conflict={conflict} onSave={saveDraft} />
      </SettingsDetails>
      <ProjectDangerSection busy={busy} error={error} onRemove={(): void => removeLocalProject(project, onClose)} />
    </section>
  )
}
