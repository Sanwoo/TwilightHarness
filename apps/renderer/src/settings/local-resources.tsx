import { useState, type ReactElement } from 'react'
import type { LocalProject, LocalSnapshot } from '@workspace/shared/shell'
import { refreshLocalView, runLocal, useLocalView } from '../app/local-state.ts'
import { desktopClient } from '../app/clients/settings.ts'
import { useSpeechStatus, useSpeechView } from '../workbench/conversation/speech/speech-state.ts'
import { refreshWorkbench, resolveWorkbenchSelection, selectWorkbench, useWorkbench } from '../workbench/workbench-state.ts'
import { openProjectFolder, useWorkspaceShell } from '../workbench/workspace-shell.ts'
import { LocalResourcesHome } from './local-resources-parts.tsx'
import { ProjectDetail } from './local-resources-project.tsx'
import { SpeechSettings } from './speech-settings.tsx'
import { speechStatusSummary } from './speech-settings-state.ts'

/** Present local projects and speech input for the active workspace scope. */
export const LocalResourcesSettings = (): ReactElement => {
  const scopeId = useLocalView((state): string | undefined => state.snapshot?.scopeId)
  return <ScopedLocalResourcesSettings key={scopeId ?? 'signed-out'} />
}

/** Recreate component input state on every scope transition, including dismissal notices. */
const ScopedLocalResourcesSettings = (): ReactElement => {
  const { snapshot, busy, error } = useLocalView()
  const [notice, setNotice] = useState('')
  const [projectId, setProjectId] = useState<string | null>(null)
  const [speechOpen, setSpeechOpen] = useState(false)
  useSpeechStatus()
  const speechStatus = useSpeechView((state) => state.status)
  const createProject = (): void => {
    if (!snapshot) return
    setNotice('')
    void openProjectFolder({ openConversation: false }).then((result): void => {
      setNotice(result?.notice ?? '')
    })
  }
  const removeProject = (target: LocalProject): void => {
    if (!snapshot || busy) return
    setNotice('')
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
      setProjectId(null)
      setNotice('项目已删除')
      void refreshLocalView()
    })
  }
  const project = projectId && snapshot ? snapshot.projects.find((row) => row.id === projectId) : undefined
  return (
    <div className="settings-column">
      {speechOpen ? (
        <SpeechSettings onBack={(): void => setSpeechOpen(false)} />
      ) : project && snapshot ? (
        <ProjectDetail project={project} snapshot={snapshot} busy={busy} error={error} onBack={(): void => setProjectId(null)} onRemoveProject={(): void => removeProject(project)} />
      ) : (
        <LocalResourcesHome
          snapshot={snapshot}
          error={error}
          busy={busy}
          notice={notice}
          speechSummary={speechStatus ? speechStatusSummary(speechStatus) : null}
          onOpenProjectFolder={createProject}
          onOpenProject={(next): void => setProjectId(next.id)}
          onOpenSpeech={(): void => setSpeechOpen(true)}
        />
      )}
    </div>
  )
}
