import { useState, type ReactElement } from 'react'
import { getDesktopBridge } from '../app/clients/settings.ts'
import { useLocalView } from '../app/local-state.ts'
import { useSpeechStatus, useSpeechView } from '../workbench/conversation/speech/speech-state.ts'
import { LocalResourcesHome } from './local-resources-parts.tsx'
import { SpeechSettings } from './speech-settings.tsx'
import { speechStatusSummary } from './speech-settings-state.ts'

/** Present local shared resources for the active workspace scope. */
export const LocalResourcesSettings = (): ReactElement => {
  const scopeId = useLocalView((state): string | undefined => state.snapshot?.scopeId)
  return <ScopedLocalResourcesSettings key={scopeId ?? 'signed-out'} />
}

/** Recreate component input state on every scope transition. */
const ScopedLocalResourcesSettings = (): ReactElement => {
  const [speechOpen, setSpeechOpen] = useState(false)
  useSpeechStatus()
  const speechStatus = useSpeechView((state) => state.status)
  const speechError = useSpeechView((state) => state.error)
  return (
    <div className="settings-column">
      {speechOpen ? (
        <SpeechSettings onBack={(): void => setSpeechOpen(false)} />
      ) : (
        <LocalResourcesHome
          speechSummary={speechStatus ? speechStatusSummary(speechStatus) : null}
          speechLoading={!!getDesktopBridge() && !speechStatus && !speechError}
          onOpenSpeech={(): void => setSpeechOpen(true)}
        />
      )}
    </div>
  )
}
