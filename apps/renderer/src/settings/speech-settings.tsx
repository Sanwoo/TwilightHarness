import type { ReactElement } from 'react'
import { getDesktopBridge } from '../app/clients/settings.ts'
import { DraftConflict } from '../app/draft-conflict.tsx'
import { speechStatusSummary, useSpeechSettingsController } from './speech-settings-state.ts'
import { SettingsDetailBreadcrumb } from './settings-detail-breadcrumb.tsx'
import { SettingsRowSkeleton } from './settings-feedback.tsx'
import {
  SpeechActions,
  SpeechDownloadProgress,
  SpeechErrorNotice,
  SpeechLanguageField,
  SpeechOfflineDirectoryField,
  SpeechRefreshAction,
  SpeechSourceField,
  speechModelName,
} from './speech-settings-parts.tsx'

const rebaseDraft =
  (draft: ReturnType<typeof useSpeechSettingsController>['draft'], revision: number | undefined): (() => void) =>
  (): void => {
    if (revision !== undefined) draft.change({ revision })
  }

/** A static settings slot shows the download and destination before explicit preparation. */
export const SpeechSettings = ({ onBack }: { onBack?: () => void }): ReactElement => {
  const controller = useSpeechSettingsController()
  const { status, error, message, draft, config, conflict, setConfig, run, preparing } = controller
  const loading = !!getDesktopBridge() && !status && !error
  const disabled = conflict || preparing || !status || status.phase === 'unsupported'
  const rebase = rebaseDraft(draft, status?.revision)
  return (
    <section aria-label="本地语音输入" className="settings-view" data-slot="speech-settings">
      {onBack ? <SettingsDetailBreadcrumb items={[{ label: '本机设置' }, { label: '本地资源', onClick: onBack }, { label: '本地语音输入' }]} /> : null}
      <header className={onBack ? 'settings-view-head' : 'settings-view-head is-top'}>
        <h2 className="settings-page-title">本地语音输入</h2>
        {status ? <p className="settings-page-subtitle">{speechStatusSummary(status)}</p> : null}
      </header>
      {loading ? (
        <section aria-label="语音设置加载中" className="settings-section">
          <SettingsRowSkeleton label="正在读取语音设置" rows={3} variant="control" />
        </section>
      ) : (
        <>
          {conflict ? <DraftConflict disabled={preparing} reload={() => draft.reset()} rebase={rebase} /> : null}
          <section aria-label="语音识别设置" className="settings-section">
            <h3 className="settings-section-title">语音识别设置</h3>
            <div className="settings-fields">
              <SpeechSourceField config={config} disabled={disabled} setConfig={setConfig} />
              {config.source === 'offline' ? <SpeechOfflineDirectoryField config={config} preparing={preparing} setConfig={setConfig} run={run} /> : null}
              <SpeechLanguageField config={config} disabled={preparing || !status} setConfig={setConfig} />
            </div>
          </section>
          <section aria-label="模型文件" className="settings-section">
            <div className="settings-section-head">
              <h3 className="settings-section-title">模型文件</h3>
              <SpeechRefreshAction controller={controller} />
            </div>
            <div className="settings-kv-list">
              <div className="settings-kv-row">
                <span className="settings-kv-key">语音模型</span>
                <span className="settings-kv-value">{speechModelName}</span>
              </div>
              <div className="settings-kv-row">
                <span className="settings-kv-key">目标位置</span>
                <span className="settings-kv-value is-muted break-all">
                  {config.source === 'offline' ? config.offlineDirectory || '请选择文件夹' : status?.cacheDirectory || '默认使用应用缓存目录'}
                </span>
              </div>
            </div>
            <SpeechDownloadProgress status={status} />
          </section>
          <SpeechActions controller={controller} />
          <SpeechErrorNotice error={error} message={message} statusError={status?.error} />
        </>
      )}
    </section>
  )
}
