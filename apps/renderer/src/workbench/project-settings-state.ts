/**
 * Module: renderer/workbench/project-settings-state
 * Responsibility: project commit context and deletion controller for local projects.
 * Boundary: owns local project IPC mutations; project UI lives in project-settings.
 */
import { toast } from 'sonner'
import type { LocalProject, LocalSnapshot } from '@workspace/shared/shell'
import { refreshLocalView, runLocal, useLocalView } from '../app/local-state.ts'
import { desktopClient } from '../app/clients/settings.ts'
import { refreshWorkbench, resolveWorkbenchSelection, selectWorkbench, useWorkbench } from './workbench-state.ts'
import { useWorkspaceShell } from './workspace-shell.ts'

/** Shared commit identifiers for project-scoped local mutations. */
export interface ProjectCommitContext {
  scopeId: string
  generation: string
  expectedRevision: number
  projectId: string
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
    if (!removed) {
      const message = useLocalView.getState().error ?? '项目删除未生效，请刷新后重试。'
      useLocalView.setState({ error: null })
      toast.error(message, { id: 'project-delete' })
      return
    }
    if (!next) return
    if (next.projects.some((row) => row.id === target.id)) {
      toast.error('项目删除未生效，项目仍存在；请刷新后重试。', { id: 'project-delete' })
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
    toast.success('项目已删除。', { id: 'project-deleted' })
    void refreshLocalView()
  })
}
