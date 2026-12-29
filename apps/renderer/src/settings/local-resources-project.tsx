/**
 * Module: renderer/settings/local-resources-project
 * Responsibility: single-column project detail view composed from authorized project sections.
 * Boundary: project draft state loads through the project controller; workspace mutations stay in the sections.
 */
import type { ReactElement } from 'react'
import type { LocalProject, LocalSnapshot } from '@workspace/shared/shell'
import { useProjectDraftController } from './local-resources-project-state.ts'
import { ProjectDangerSection, ProjectDraftControls, ProjectDraftField, ProjectFileSection, ProjectGrantSection, ProjectPermissionSection } from './local-resources-project-parts.tsx'
import { SettingsDetails } from './settings-details.tsx'
import { SettingsDetailBreadcrumb } from './settings-detail-breadcrumb.tsx'

/** Detail view for one local project with permissions, grants, collapsed files and advanced draft editing. */
export const ProjectDetail = ({
  project,
  snapshot,
  busy,
  error,
  onBack,
  onRemoveProject,
}: {
  project: LocalProject
  snapshot: LocalSnapshot
  busy: boolean
  error?: string | null | undefined
  onBack: () => void
  onRemoveProject: () => void
}): ReactElement => {
  const { reading, draft, conflict, context, saveDraft } = useProjectDraftController(project, snapshot)
  return (
    <section aria-label={`项目 ${project.name}`} className="settings-view">
      <SettingsDetailBreadcrumb items={[{ label: '本机设置' }, { label: '本地资源', onClick: onBack }, { label: project.name }]} />
      <header className="settings-view-head">
        <h2 className="settings-page-title">{project.name}</h2>
        <p className="settings-page-subtitle">{project.folder ? `${project.folder.path} · 已授权` : '尚未关联项目文件夹'}</p>
      </header>
      <ProjectPermissionSection project={project} busy={busy} context={context} />
      <ProjectGrantSection project={project} busy={busy} context={context} />
      <ProjectFileSection files={project.files} />
      <SettingsDetails summary="项目草稿">
        <ProjectDraftField project={project} draft={draft} reading={reading} busy={busy} />
        <ProjectDraftControls project={project} draft={draft} reading={reading} busy={busy} conflict={conflict} onSave={saveDraft} />
      </SettingsDetails>
      <ProjectDangerSection busy={busy} error={error} onRemove={onRemoveProject} />
    </section>
  )
}
