/**
 * Module: renderer/settings/local-resources-project-state
 * Responsibility: project draft loading, conflict detection and save controller for local projects.
 * Boundary: owns project draft storage and IPC queries; project UI lives in local-resources-project.
 */
import type { UseQueryResult } from '@tanstack/react-query'
import type { LocalOutput, LocalProject, LocalSnapshot } from '@workspace/shared/shell'
import { runLocal } from '../app/local-state.ts'
import { createSessionDraft, type Draft } from '../app/session-draft.ts'
import { localQueries, localQueryKey, useLocalQuery } from '../app/query-client.ts'
import { desktopClient, getDesktopBridge } from '../app/clients/settings.ts'

/** Shared commit identifiers for project-scoped local mutations. */
export interface ProjectCommitContext {
  scopeId: string
  generation: string
  expectedRevision: number
  projectId: string
}

/** Draft, query and save state for one local project's editable text. */
export interface ProjectDraftController {
  scope: { scopeId: string; generation: string }
  reading: UseQueryResult<LocalOutput<'loadDraft'>>
  draft: Draft<{ text: string; draftId: string | null }>
  conflict: boolean
  context: ProjectCommitContext
  saveDraft: () => void
}

const projectDrafts = createSessionDraft<{ text: string; draftId: string | null }>()

/** Load the confirmed project draft and keep user edits separate until explicitly saved. */
export const useProjectDraftController = (project: LocalProject, snapshot: LocalSnapshot): ProjectDraftController => {
  const scope = { scopeId: snapshot.scopeId, generation: snapshot.generation }
  const reading = useLocalQuery({
    queryKey: localQueryKey('project-draft', scope, project.id, project.draftId),
    enabled: !!getDesktopBridge(),
    read: () => desktopClient.loadDraft({ ...scope, projectId: project.id }),
  })
  const draft = projectDrafts.useDraft(scope, project.id, { text: reading.data?.text ?? '', draftId: reading.data?.draftId ?? project.draftId })
  const conflict = draft.edited && draft.value.draftId !== project.draftId
  const context = { scopeId: snapshot.scopeId, generation: snapshot.generation, expectedRevision: snapshot.revision, projectId: project.id }
  const saveDraft = (): void => {
    const submitted = draft.value
    void runLocal(async (): Promise<LocalSnapshot> => {
      const next = await desktopClient.saveDraft({ ...context, text: submitted.text })
      const draftId = next.projects.find((row) => row.id === project.id)!.draftId
      localQueries.setQueryData(localQueryKey('project-draft', scope, project.id, draftId), { revision: next.revision, draftId, text: submitted.text })
      return next
    }).then((saved): void => {
      if (saved) draft.reset(submitted)
    })
  }
  return { scope, reading, draft, conflict, context, saveDraft }
}
