import type { ReactElement } from 'react'
import { FieldGroup } from '@workspace/ui/components/field'
import { DraftConflict } from '../app/draft-conflict.tsx'
import { useSpeechSettingsController } from './speech-settings-state.ts'
import {
  SpeechActions,
  SpeechDownloadProgress,
  SpeechErrorNotice,
  SpeechLanguageField,
  SpeechOfflineDirectoryField,
  SpeechSourceField,
  SpeechStatusSummary,
  SpeechTechnicalDetails,
} from './speech-settings-parts.tsx'

/** A static settings slot shows the download and destination before explicit preparation. */
export const SpeechSettings = (): ReactElement => {
  const controller = useSpeechSettingsController()
  const { status, error, message, draft, config, conflict, setConfig, run, preparing } = controller
  const disabled = conflict || preparing || !status || status.phase === 'unsupported'
  return (
    <section aria-label="本地语音输入" className="settings-section" data-slot="speech-settings">
      <h2 className="text-lg font-medium">本地语音输入</h2>
      {conflict ? <DraftConflict disabled={preparing} reload={() => draft.reset()} rebase={() => draft.change({ revision: status!.revision })} /> : null}
      <p className="text-muted-foreground text-sm">每次最多录音 60 秒，仅在本机内存中处理。识别结果写入草稿后由你发送。</p>
      <SpeechStatusSummary status={status} />
      <FieldGroup className="settings-form">
        <SpeechSourceField config={config} disabled={disabled} setConfig={setConfig} />
        {config.source === 'offline' ? <SpeechOfflineDirectoryField config={config} preparing={preparing} setConfig={setConfig} run={run} /> : null}
        <SpeechLanguageField config={config} disabled={preparing || !status} setConfig={setConfig} />
      </FieldGroup>
      <p className="text-xs break-all">目标位置：{config.source === 'offline' ? config.offlineDirectory || '请选择目录' : status?.cacheDirectory}</p>
      <p className="text-muted-foreground text-xs">首次下载约 230 MiB，完整缓存可复用。</p>
      <SpeechTechnicalDetails status={status} />
      <SpeechDownloadProgress status={status} />
      <SpeechActions controller={controller} />
      <SpeechErrorNotice error={error} message={message} statusError={status?.error} />
    </section>
  )
}
