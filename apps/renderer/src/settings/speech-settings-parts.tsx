/**
 * Module: renderer/settings/speech-settings-parts
 * Responsibility: speech resource status, source, language and action controls.
 * Boundary: presentational controls driven by the speech settings controller.
 */
import type { ReactElement } from 'react'
import { CircleHelpIcon } from 'lucide-react'
import type { SpeechConfig, SpeechStatus } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Progress } from '@workspace/ui/components/progress'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { TooltipHint } from '@workspace/ui/composites/tooltip-hint'
import { toast } from 'sonner'
import { desktopClient } from '../app/clients/settings.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { useSpeechView } from '../workbench/conversation/speech/speech-state.ts'
import type { SpeechSettingsController } from './speech-settings-state.ts'
import { SettingsQuietButton, SettingsTextButton } from './settings-feedback.tsx'

/** Model identity shown in settings for the fixed local speech assets. */
export const speechModelName = 'SenseVoice Small int8（中/英/日/韩/粤）+ Silero VAD'
const labels = { auto: '自动', zh: '普通话', en: '英语', ja: '日语', ko: '韩语', yue: '粤语' } as const
const sourceOptions = [
  { value: 'huggingface', label: '在线下载 · Hugging Face' },
  { value: 'mirror', label: '在线下载 · 镜像' },
  { value: 'offline', label: '本地文件夹 · 不联网' },
]
const languageOptions = Object.entries(labels).map(([value, label]) => ({ value, label }))

/** Speech resource source row with network and offline options. */
export const SpeechSourceField = ({ config, disabled, setConfig }: { config: SpeechConfig; disabled: boolean; setConfig: (config: SpeechConfig) => void }): ReactElement => (
  <div className="settings-item-row">
    <span className="settings-item-copy">
      <span className="settings-row-name" id="speech-source-label">
        模型下载方式
      </span>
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

const offlineDirectoryHelp = (
  <div className="flex max-w-64 flex-col gap-1.5">
    <span>离线目录需直接包含以下 3 个文件：</span>
    <ul className="flex list-disc flex-col gap-0.5 pl-4">
      <li>
        <code className="font-mono">model.int8.onnx</code>：SenseVoice int8 模型
      </li>
      <li>
        <code className="font-mono">tokens.txt</code>：模型词表
      </li>
      <li>
        <code className="font-mono">silero_vad.onnx</code>：Silero VAD 模型
      </li>
    </ul>
    <span>需与内置模型版本一致，且均为普通文件（非符号链接）。</span>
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
      <span className="flex items-center gap-1">
        <span className="settings-row-name">离线资源目录</span>
        <TooltipHint content={offlineDirectoryHelp}>
          <Button type="button" variant="ghost" size="icon-xs" className="settings-help-button" aria-label="离线资源目录所需文件">
            <CircleHelpIcon aria-hidden="true" />
          </Button>
        </TooltipHint>
      </span>
    </span>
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
      选择文件夹
    </Button>
  </div>
)

/** Recognition language row for speech transcription. */
export const SpeechLanguageField = ({ config, disabled, setConfig }: { config: SpeechConfig; disabled: boolean; setConfig: (config: SpeechConfig) => void }): ReactElement => (
  <div className="settings-item-row">
    <span className="settings-item-copy">
      <span className="settings-row-name">识别语言</span>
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
  const { status, config, conflict, preparing, cancelledRef, run, save } = controller
  const unavailable = conflict || preparing || !status || status.phase === 'unsupported'
  const prepareLabel = config.source === 'offline' ? '校验离线资源' : status?.phase === 'standby' ? '重新校验模型' : '下载并准备模型'
  return (
    <div className="settings-form-actions is-end">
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
            void desktopClient.cancelSpeechPreparation().catch((error: unknown): void => {
              toast.error(ipcErrorMessage(error, '取消语音准备失败，请重试。'), { id: 'speech-settings-operation' })
            })
          }}
        >
          取消准备
        </SettingsQuietButton>
      ) : null}
    </div>
  )
}

/** Status and speech resource error notice; operation failures use toast feedback. */
export const SpeechErrorNotice = ({ error, statusError }: { error: string; statusError: string | null | undefined }): ReactElement | null => {
  const notice = error || statusError
  return notice ? (
    <p role="alert" className="settings-status-line is-error">
      {notice}
    </p>
  ) : null
}
