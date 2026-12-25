/**
 * Module: renderer/settings/speech-settings-parts
 * Responsibility: speech resource status, source, language, diagnostics and action controls.
 * Boundary: presentational controls driven by the speech settings controller.
 */
import type { ReactElement } from 'react'
import type { SpeechConfig, SpeechStatus } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Input } from '@workspace/ui/components/input'
import { Progress } from '@workspace/ui/components/progress'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { desktopClient } from '../app/clients/settings.ts'
import { useSpeechView } from '../workbench/conversation/speech/speech-state.ts'
import type { SpeechSettingsController } from './speech-settings-state.ts'
import { SettingsQuietButton, SettingsTextButton } from './settings-feedback.tsx'

const labels = { auto: '自动', zh: '普通话', en: '英语', ja: '日语', ko: '韩语', yue: '粤语' } as const
const sourceOptions = [
  { value: 'huggingface', label: 'Hugging Face · huggingface.co' },
  { value: 'mirror', label: '镜像 · hf-mirror.com' },
  { value: 'offline', label: '离线目录 · 不访问网络' },
]
const languageOptions = Object.entries(labels).map(([value, label]) => ({ value, label }))

/** Speech resource source row with network and offline options. */
export const SpeechSourceField = ({ config, disabled, setConfig }: { config: SpeechConfig; disabled: boolean; setConfig: (config: SpeechConfig) => void }): ReactElement => (
  <div className="settings-item-row">
    <span className="settings-item-copy">
      <span className="settings-row-name" id="speech-source-label">
        识别来源
      </span>
      <span className="settings-item-desc">识别结果只写入当前草稿，由你确认后发送。</span>
    </span>
    <SelectControl
      id="speech-source"
      ariaLabel="语音资源来源"
      triggerClassName="settings-row-select"
      disabled={disabled}
      value={config.source}
      options={sourceOptions}
      onValueChange={(source): void => setConfig({ ...config, source: source as SpeechConfig['source'] })}
    />
  </div>
)

/** Offline model directory row with a native directory chooser action. */
export const SpeechOfflineDirectoryField = ({
  config,
  preparing,
  setConfig,
  run,
}: {
  config: SpeechConfig
  preparing: boolean
  setConfig: (config: SpeechConfig) => void
  run: (action: () => Promise<unknown>) => void
}): ReactElement => (
  <div className="settings-item-row">
    <span className="settings-item-copy">
      <label className="settings-row-name" htmlFor="speech-offline-directory">
        离线资源目录
      </label>
      <span className="settings-item-desc">不访问网络，从该目录读取模型资源。</span>
    </span>
    <span className="settings-path-control">
      <Input id="speech-offline-directory" value={config.offlineDirectory} disabled={preparing} onChange={(event): void => setConfig({ ...config, offlineDirectory: event.target.value })} />
      <Button
        type="button"
        variant="outline"
        disabled={preparing}
        onClick={(): void => {
          void run(async (): Promise<void> => {
            const selected = await desktopClient.chooseSpeechDirectory()
            if (selected) setConfig({ ...config, offlineDirectory: selected })
          })
        }}
      >
        选择目录
      </Button>
    </span>
  </div>
)

/** Recognition language row for speech transcription. */
export const SpeechLanguageField = ({ config, disabled, setConfig }: { config: SpeechConfig; disabled: boolean; setConfig: (config: SpeechConfig) => void }): ReactElement => (
  <div className="settings-item-row">
    <span className="settings-item-copy">
      <label className="settings-row-name" htmlFor="speech-language">
        识别语言
      </label>
      <span className="settings-item-desc">自动识别或指定转写语言。</span>
    </span>
    <SelectControl
      id="speech-language"
      ariaLabel="语音识别语言"
      triggerClassName="settings-row-select"
      value={config.language}
      disabled={disabled}
      options={languageOptions}
      onValueChange={(language): void => setConfig({ ...config, language: language as SpeechConfig['language'] })}
    />
  </div>
)

/** SenseVoice runtime and model asset diagnostics shown in the advanced disclosure. */
export const SpeechTechnicalDetails = ({ status }: { status: SpeechStatus | null }): ReactElement => (
  <div className="flex flex-col gap-2">
    <p className="settings-status-line">SenseVoice · CPU · INT8{status ? ` · ${status.platform}` : ''}</p>
    <ul className="settings-status-line flex flex-col gap-1" style={{ listStyle: 'none', padding: 0 }}>
      {status?.assets.map((asset) => (
        <li key={asset.name}>
          {asset.name} · {(asset.bytes / 1024 / 1024).toFixed(2)} MiB
        </li>
      ))}
    </ul>
    <p className="settings-status-line">资源合计约 230.18 MiB，按固定大小和 SHA-256 校验。</p>
  </div>
)

/** Download progress bar shown while speech model preparation is active. */
export const SpeechDownloadProgress = ({ status }: { status: SpeechStatus | null }): ReactElement | null => {
  if (!status || status.phase !== 'downloading') return null
  const percent = status.totalBytes > 0 ? Math.min(100, Math.max(0, (status.completedBytes / status.totalBytes) * 100)) : 0
  return (
    <div className="settings-speech-progress">
      <Progress value={percent} aria-label="语音模型下载进度" />
      <p className="settings-status-line">
        {(status.completedBytes / 1024 / 1024).toFixed(1)} / {(status.totalBytes / 1024 / 1024).toFixed(1)} MiB
      </p>
    </div>
  )
}

/** Header refresh action that rereads speech resource state without saving configuration. */
export const SpeechRefreshAction = ({ controller }: { controller: SpeechSettingsController }): ReactElement => {
  const { busy, run } = controller
  return (
    <SettingsTextButton
      disabled={busy}
      onClick={(): void => {
        void run(async (): Promise<void> => {
          useSpeechView.setState({ status: await desktopClient.inspectSpeech() })
        })
      }}
    >
      刷新资源状态
    </SettingsTextButton>
  )
}

/** Prepare, save, cancel actions for speech resources; preparation records the current configuration first. */
export const SpeechActions = ({ controller }: { controller: SpeechSettingsController }): ReactElement => {
  const { status, config, conflict, preparing, cancelledRef, run, save, setMessage } = controller
  const unavailable = conflict || preparing || !status || status.phase === 'unsupported'
  const prepareLabel = config.source === 'offline' ? '校验离线资源' : status?.phase === 'standby' ? '重新校验模型' : '下载并准备模型'
  return (
    <div className="settings-form-actions">
      <Button
        type="button"
        disabled={unavailable}
        onClick={(): void => {
          void run(async (): Promise<void> => {
            cancelledRef.current = false
            await save()
            if (!cancelledRef.current) await desktopClient.prepareSpeech()
          })
        }}
      >
        {prepareLabel}
      </Button>
      {preparing ? (
        <SettingsQuietButton
          onClick={(): void => {
            cancelledRef.current = true
            void desktopClient.cancelSpeechPreparation().catch((error: unknown): void => setMessage(error instanceof Error ? error.message : '取消失败'))
          }}
        >
          取消准备
        </SettingsQuietButton>
      ) : null}
    </div>
  )
}

/** Combined status, mutation and speech error notice. */
export const SpeechErrorNotice = ({ error, message, statusError }: { error: string; message: string; statusError: string | null | undefined }): ReactElement | null => {
  const notice = error || message || statusError
  return notice ? (
    <p role="alert" className="settings-status-line is-error">
      {notice} 可切换来源、修复离线资源或重试准备。
    </p>
  ) : null
}
