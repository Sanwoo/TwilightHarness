import { useState, type ReactElement } from 'react'
import { refreshLocalView, runLocal, useLocalView } from '../app/local-state.ts'
import { desktopClient } from '../app/clients/settings.ts'
import { useSpeechStatus, useSpeechView } from '../workbench/conversation/speech/speech-state.ts'
import { openProjectFolder } from '../workbench/workspace-shell.ts'
import { LocalResourcesHome } from './local-resources-parts.tsx'
import { ProjectDetail } from './local-resources-project.tsx'
import { SpeechSettings } from './speech-settings.tsx'
import { speechStatusSummary } from './speech-settings-state.ts'

/** Present local projects, speech input and storage recovery for the active workspace scope. */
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
  const project = projectId && snapshot ? snapshot.projects.find((row) => row.id === projectId) : undefined
  return (
    <div className="settings-column">
      {speechOpen ? (
        <SpeechSettings onBack={(): void => setSpeechOpen(false)} />
      ) : project && snapshot ? (
        <ProjectDetail project={project} snapshot={snapshot} busy={busy} onBack={(): void => setProjectId(null)} />
      ) : (
        <LocalResourcesHome
          snapshot={snapshot}
          error={error}
          busy={busy}
          notice={notice}
          speechSummary={speechStatusSummary(speechStatus)}
          onOpenProjectFolder={createProject}
          onOpenProject={(next): void => setProjectId(next.id)}
          onOpenSpeech={(): void => setSpeechOpen(true)}
          onRefresh={(): void => {
            void refreshLocalView()
          }}
          onRecover={(): void => {
            if (!snapshot) return
            void runLocal(async () => desktopClient.recoverLocalStorage({ scopeId: snapshot.scopeId, generation: snapshot.generation }))
          }}
        />
      )}
    </div>
  )
}
