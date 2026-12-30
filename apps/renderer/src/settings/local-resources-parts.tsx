/**
 * Module: renderer/settings/local-resources-parts
 * Responsibility: local shared feature entry on the local resources home view.
 * Boundary: presentational home view; speech state and actions stay in LocalResourcesSettings.
 */
import type { ReactElement } from 'react'
import { SettingsRowSkeleton } from './settings-feedback.tsx'
import { SettingsListRow } from './settings-list-row.tsx'
import { SettingsPageHeader } from './settings-page-header.tsx'

interface LocalResourcesHomeProps {
  speechSummary: string | null
  speechLoading: boolean
  onOpenSpeech: () => void
}

/** Local shared features in the shared single-column settings language. */
export const LocalResourcesHome = ({ speechSummary, speechLoading, onOpenSpeech }: LocalResourcesHomeProps): ReactElement => (
  <section aria-label="本地资源" className="settings-view">
    <SettingsPageHeader title="本地资源" />
    {speechLoading ? (
      <SettingsRowSkeleton label="正在读取本地资源" rows={1} variant="list" />
    ) : (
      <div className="settings-list">
        <SettingsListRow
          onSelect={onOpenSpeech}
          content={
            <>
              <span className="settings-row-name">本地语音输入</span>
              {speechSummary ? <span className="settings-row-meta">{speechSummary}</span> : null}
            </>
          }
        />
      </div>
    )}
  </section>
)
