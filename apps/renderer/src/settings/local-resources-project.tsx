/**
 * Module: renderer/settings/local-resources-project
 * Responsibility: collapsible local project entry and composition of its authorized resource sections.
 * Boundary: mounts project resources lazily through the project draft controller.
 */
import { useState, type ReactElement } from 'react'
import type { LocalProject, LocalSnapshot } from '@workspace/shared/shell'
import { useProjectDraftController } from './local-resources-project-state.ts'
import { ProjectDraftControls, ProjectDraftField, ProjectFileList, ProjectGrantList, ProjectPermissionSection } from './local-resources-project-parts.tsx'

interface ProjectResourceProps {
  project: LocalProject
  snapshot: LocalSnapshot
  busy: boolean
}

/** Collapsible project entry that mounts its editable resources only while open. */
export const ProjectDisclosure = (props: ProjectResourceProps): ReactElement => {
  const [open, setOpen] = useState(false)
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{props.project.name}</summary>
      {open ? <ProjectResources {...props} /> : null}
    </details>
  )
}

/** Edit an owned project using opaque IDs and the last acknowledged revision. */
const ProjectResources = ({ project, snapshot, busy }: ProjectResourceProps): ReactElement => {
  const { reading, draft, conflict, context, saveDraft } = useProjectDraftController(project, snapshot)
  return (
    <article className="flex min-w-0 flex-col gap-4 rounded-xl border p-4">
      <ProjectPermissionSection project={project} busy={busy} context={context} />
      <ProjectGrantList project={project} busy={busy} context={context} />
      <ProjectFileList files={project.files} />
      <ProjectDraftField project={project} draft={draft} reading={reading} busy={busy} />
      <ProjectDraftControls project={project} draft={draft} reading={reading} busy={busy} conflict={conflict} onSave={saveDraft} />
    </article>
  )
}
