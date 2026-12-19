/**
 * Module: renderer/settings/speech-settings-parts
 * Responsibility: speech resource status, source, language, diagnostics and action controls.
 * Boundary: presentational controls driven by the speech settings controller.
 */
import type { ReactElement } from 'react'
import type { SpeechConfig, SpeechStatus } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { desktopClient } from '../app/clients/settings.ts'
import { useSpeechView } from '../workbench/conversation/speech/speech-state.ts'
import type { SpeechSettingsController } from './speech-settings-state.ts'

const labels = { auto: '自动', zh: '普通话', en: '英语', ja: '日语', ko: '韩语', yue: '粤语' } as const

/** One-line status summary for speech model readiness and worker state. */
export const SpeechStatusSummary = ({ status }: { status: SpeechStatus | null }): ReactElement => (
  <p role="status" className="text-sm">
    {status
      ? `${status.phase === 'standby' ? '资源就绪' : status.phase === 'unsupported' ? '当前系统不可用' : status.stage || '尚未准备'} · ${status.worker === 'loading' ? '正在加载模型' : status.worker === 'ready' ? '模型已唤醒' : '模型未加载'}`
      : '正在读取语音资源…'}
  </p>
)

/** Speech resource source selector with network and offline options. */
export const SpeechSourceField = ({ config, disabled, setConfig }: { config: SpeechConfig; disabled: boolean; setConfig: (config: SpeechConfig) => void }): ReactElement => (
  <Field data-disabled={disabled}>
    <FieldLabel htmlFor="speech-source">资源来源</FieldLabel>
    <Select disabled={disabled} value={config.source} onValueChange={(source): void => setConfig({ ...config, source: source as SpeechConfig['source'] })}>
      <SelectTrigger id="speech-source" aria-label="语音资源来源">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectItem value="huggingface">Hugging Face · huggingface.co</SelectItem>
          <SelectItem value="mirror">镜像 · hf-mirror.com</SelectItem>
          <SelectItem value="offline">离线目录 · 不访问网络</SelectItem>
        </SelectGroup>
      </SelectContent>
    </Select>
  </Field>
)

/** Offline model directory input and native directory chooser action. */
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
  <Field data-disabled={preparing}>
    <FieldLabel htmlFor="speech-offline-directory">离线资源目录</FieldLabel>
    <div className="settings-inline-form">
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
    </div>
  </Field>
)

/** Recognition language selector for speech transcription. */
export const SpeechLanguageField = ({ config, disabled, setConfig }: { config: SpeechConfig; disabled: boolean; setConfig: (config: SpeechConfig) => void }): ReactElement => (
  <Field data-disabled={disabled}>
    <FieldLabel htmlFor="speech-language">识别语言</FieldLabel>
    <Select value={config.language} disabled={disabled} onValueChange={(language): void => setConfig({ ...config, language: language as SpeechConfig['language'] })}>
      <SelectTrigger id="speech-language" aria-label="语音识别语言">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {Object.entries(labels).map(([value, label]) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  </Field>
)

/** Collapsible SenseVoice runtime and model asset diagnostics. */
export const SpeechTechnicalDetails = ({ status }: { status: SpeechStatus | null }): ReactElement => (
  <details className="text-muted-foreground text-xs">
    <summary className="cursor-pointer">技术详情</summary>
    <p className="my-2">SenseVoice · CPU · INT8{status ? ` · ${status.platform}` : ''}</p>
    <ul className="flex flex-col gap-1">
      {status?.assets.map((asset) => (
        <li key={asset.name}>
          {asset.name} · {(asset.bytes / 1024 / 1024).toFixed(2)} MiB
        </li>
      ))}
    </ul>
    <p className="mt-2">资源合计约 230.18 MiB，按固定大小和 SHA-256 校验。</p>
  </details>
)

/** Download progress bar shown while speech model preparation is active. */
export const SpeechDownloadProgress = ({ status }: { status: SpeechStatus | null }): ReactElement | null => {
  if (!status || status.phase !== 'downloading') return null
  return (
    <div>
      <progress className="w-full" aria-label="语音模型下载进度" value={status.completedBytes} max={status.totalBytes} />
      <p className="text-xs">
        {(status.completedBytes / 1024 / 1024).toFixed(1)} / {(status.totalBytes / 1024 / 1024).toFixed(1)} MiB
      </p>
    </div>
  )
}

/** Save, prepare/cancel, refresh and status feedback actions for speech resources. */
export const SpeechActions = ({ controller }: { controller: SpeechSettingsController }): ReactElement => {
  const { status, config, conflict, preparing, busy, cancelledRef, run, save, setMessage } = controller
  const unavailable = conflict || preparing || !status || status.phase === 'unsupported'
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        type="button"
        variant="outline"
        disabled={unavailable}
        onClick={(): void => {
          void run(save)
        }}
      >
        保存语音设置
      </Button>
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
        {config.source === 'offline' ? '校验离线资源' : status?.phase === 'standby' ? '重新校验模型' : '准备模型'}
      </Button>
      {preparing ? (
        <Button
          type="button"
          variant="outline"
          onClick={(): void => {
            cancelledRef.current = true
            void desktopClient.cancelSpeechPreparation().catch((error: unknown): void => setMessage(error instanceof Error ? error.message : '取消失败'))
          }}
        >
          取消准备
        </Button>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        disabled={busy}
        onClick={(): void => {
          void run(async (): Promise<void> => {
            useSpeechView.setState({ status: await desktopClient.inspectSpeech() })
          })
        }}
      >
        刷新资源状态
      </Button>
    </div>
  )
}

/** Combined status, mutation and speech error notice. */
export const SpeechErrorNotice = ({ error, message, statusError }: { error: string; message: string; statusError: string | null | undefined }): ReactElement | null => {
  const notice = error || message || statusError
  return notice ? (
    <p role="alert" className="text-destructive text-sm">
      {notice} 可切换来源、修复离线资源或重试准备。
    </p>
  ) : null
}
