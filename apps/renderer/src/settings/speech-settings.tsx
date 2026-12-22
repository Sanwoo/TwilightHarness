import { ChevronDown, ChevronLeft } from 'lucide-react'
import type { ReactElement } from 'react'
import { DraftConflict } from '../app/draft-conflict.tsx'
import { speechStatusSummary, useSpeechSettingsController } from './speech-settings-state.ts'
import { SpeechActions, SpeechDownloadProgress, SpeechErrorNotice, SpeechLanguageField, SpeechOfflineDirectoryField, SpeechSourceField, SpeechTechnicalDetails } from './speech-settings-parts.tsx'

const rebaseDraft =
  (draft: ReturnType<typeof useSpeechSettingsController>['draft'], revision: number | undefined): (() => void) =>
  (): void => {
    if (revision !== undefined) draft.change({ revision })
  }

/** A static settings slot shows the download and destination before explicit preparation. */
export const SpeechSettings = ({ onBack }: { onBack?: () => void }): ReactElement => {
  const controller = useSpeechSettingsController()
  const { status, error, message, draft, config, conflict, setConfig, run, preparing } = controller
  const disabled = conflict || preparing || !status || status.phase === 'unsupported'
  const rebase = rebaseDraft(draft, status?.revision)
  return (
    <section aria-label="本地语音输入" className="settings-view" data-slot="speech-settings">
      {onBack ? (
        <button type="button" className="settings-back" onClick={onBack}>
          <ChevronLeft aria-hidden="true" />
          <span>本地资源</span>
        </button>
      ) : null}
      <header className={onBack ? 'settings-view-head' : 'settings-view-head is-top'}>
        <h2 className="settings-page-title">本地语音输入</h2>
        <p className="settings-page-subtitle">{speechStatusSummary(status)} · 每次最多 60 秒，仅在本机处理</p>
      </header>
      {conflict ? <DraftConflict disabled={preparing} reload={() => draft.reset()} rebase={rebase} /> : null}
      <section aria-label="识别配置" className="settings-section">
        <h3 className="settings-section-title">识别配置</h3>
        <div className="settings-fields">
          <SpeechSourceField config={config} disabled={disabled} setConfig={setConfig} />
          {config.source === 'offline' ? <SpeechOfflineDirectoryField config={config} preparing={preparing} setConfig={setConfig} run={run} /> : null}
          <SpeechLanguageField config={config} disabled={preparing || !status} setConfig={setConfig} />
        </div>
      </section>
      <section aria-label="模型文件" className="settings-section">
        <h3 className="settings-section-title">模型文件</h3>
        <div className="settings-kv-list">
          <div className="settings-kv-row">
            <span className="settings-kv-key">状态</span>
            <span className="settings-kv-value is-muted">{speechStatusSummary(status)}</span>
          </div>
          <div className="settings-kv-row">
            <span className="settings-kv-key">目标位置</span>
            <span className="settings-kv-value is-muted break-all">{config.source === 'offline' ? config.offlineDirectory || '请选择目录' : status?.cacheDirectory || '默认使用应用缓存目录'}</span>
          </div>
          <div className="settings-kv-row">
            <span className="settings-kv-key">首次下载</span>
            <span className="settings-kv-value is-muted">约 230 MiB，完整缓存可复用</span>
          </div>
        </div>
        <SpeechDownloadProgress status={status} />
      </section>
      <details className="settings-details">
        <summary>
          <span>高级选项</span>
          <ChevronDown aria-hidden="true" className="settings-details-chevron" />
        </summary>
        <div className="settings-details-body">
          <SpeechTechnicalDetails status={status} />
        </div>
      </details>
      <SpeechActions controller={controller} />
      <SpeechErrorNotice error={error} message={message} statusError={status?.error} />
    </section>
  )
}
