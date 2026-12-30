/**
 * Module: renderer/workbench/project-settings-state
 * Responsibility: project draft loading, conflict detection, save and deletion controllers for local projects.
 * Boundary: owns project draft storage and local project IPC mutations; project UI lives in project-settings.
 */
import type { UseQueryResult } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { LocalOutput, LocalProject, LocalSnapshot } from '@workspace/shared/shell'
import { refreshLocalView, runLocal, useLocalView } from '../app/local-state.ts'
import { createSessionDraft, type Draft } from '../app/session-draft.ts'
import { localQueries, localQueryKey, useLocalQuery } from '../app/query-client.ts'
import { desktopClient, getDesktopBridge } from '../app/clients/settings.ts'
import { refreshWorkbench, resolveWorkbenchSelection, selectWorkbench, useWorkbench } from './workbench-state.ts'
import { useWorkspaceShell } from './workspace-shell.ts'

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
      if (saved) {
        draft.reset(submitted)
        toast.success('草稿已保存。', { id: 'project-draft-save' })
      }
    })
  }
  return { scope, reading, draft, conflict, context, saveDraft }
}

/** Delete one local project through main's native confirmation, then close its dialog and refresh workspace state. */
export const removeLocalProject = (target: LocalProject, onRemoved: () => void): void => {
  const { snapshot, busy } = useLocalView.getState()
  if (!snapshot || busy) return
  let next: LocalSnapshot | undefined
  void runLocal(async (): Promise<LocalSnapshot> => {
    next = await desktopClient.removeProject({
      scopeId: snapshot.scopeId,
      generation: snapshot.generation,
      expectedRevision: snapshot.revision,
      projectId: target.id,
    })
    return next
  }).then((removed): void => {
    if (!removed || !next) return
    if (next.projects.some((row) => row.id === target.id)) {
      useLocalView.setState({ error: '项目未删除，请重试。' })
      return
    }
    const workspaceScope = { scopeId: next.scopeId, generation: next.generation }
    const workspace = useWorkbench.getState()
    const selection = resolveWorkbenchSelection(workspace.snapshot, workspace)
    const currentProjectId = workspace.projectId || selection?.projectId
    if (currentProjectId === target.id) {
      useWorkspaceShell.setState({ creating: true, draft: '', sessionId: undefined, creatingSession: false, sessionError: '' })
      selectWorkbench(next.projects[0]?.id ?? '', '')
      if (!workspace.snapshot) void refreshWorkbench(workspaceScope)
    } else if (workspace.scope === `${workspaceScope.scopeId}:${workspaceScope.generation}` || workspace.snapshot || workspace.projectId) {
      void refreshWorkbench(workspaceScope)
    }
    onRemoved()
    toast.success('项目已删除', { id: 'project-deleted' })
    void refreshLocalView()
  })
}
