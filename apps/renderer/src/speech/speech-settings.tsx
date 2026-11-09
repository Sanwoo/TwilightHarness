import { useRef, useState, type ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Input } from '@workspace/ui/components/input'
import { usePanelState } from '../app/use-panel-state.ts'
import type { SpeechConfig } from '@workspace/contracts'
import { useSpeechStatus, useSpeechView } from './speech-state.ts'

const labels = { auto: '自动', zh: '普通话', en: '英语', ja: '日语', ko: '韩语', yue: '粤语' } as const
/** A static settings slot shows the download and destination before explicit preparation. */
export const SpeechSettings = (): ReactElement => {
  useSpeechStatus()
  const { status, error } = useSpeechView()
  const [{ busy, message }, setPanel] = usePanelState(() => ({ busy: false, message: '' }))
  const [edited, setEdited] = useState<{ revision: number; config: SpeechConfig }>()
  const config = edited && edited.revision === status?.revision ? edited.config : (status?.config ?? { source: 'huggingface', offlineDirectory: '', language: 'auto' })
  const setConfig = (config: SpeechConfig): void => setEdited({ revision: status?.revision ?? -1, config })
  const cancelled = useRef(false)
  const preparing = busy || status?.phase === 'downloading' || status?.phase === 'checking'
  const run = async (action: () => Promise<unknown>): Promise<void> => {
    setPanel({ busy: true, message: '' })
    try {
      await action()
    } catch (error: unknown) {
      setPanel({ message: error instanceof Error ? error.message : '语音操作失败，请重试。' })
    } finally {
      setPanel({ busy: false })
    }
  }
  const save = async (): Promise<void> => {
    await window.harness!.configureSpeech({ expectedRevision: status!.revision, config })
  }
  return (
    <section aria-label="本地语音输入" className="settings-section" data-slot="speech-settings">
      <h2 className="text-lg font-medium">SenseVoice · 本机语音</h2>
      <p className="text-muted-foreground text-sm">CPU · INT8 · 最多 60 秒。录音仅在本机内存中处理，识别结果写入草稿后由你发送。</p>
      <p role="status" className="text-sm">
        {status
          ? `${status.platform} · ${status.phase === 'standby' ? '资源就绪' : status.phase === 'unsupported' ? '不可用' : status.stage || '尚未准备'} · ${status.worker === 'loading' ? '正在加载模型' : status.worker === 'ready' ? '模型已唤醒' : '模型未加载'}`
          : '正在读取语音资源…'}
      </p>
      <label className="flex flex-col gap-2 text-sm">
        资源来源
        <select
          aria-label="语音资源来源"
          className="border-input rounded-md border bg-transparent p-2"
          disabled={preparing || !status || status.phase === 'unsupported'}
          value={config.source}
          onChange={(event): void => setConfig({ ...config, source: event.target.value as SpeechConfig['source'] })}
        >
          <option value="huggingface">Hugging Face · huggingface.co</option>
          <option value="mirror">镜像 · hf-mirror.com</option>
          <option value="offline">离线目录 · 不访问网络</option>
        </select>
      </label>
      {config.source === 'offline' ? (
        <div className="flex flex-col gap-2">
          <label className="text-sm" htmlFor="speech-offline-directory">
            离线资源目录
          </label>
          <div className="flex gap-2">
            <Input id="speech-offline-directory" value={config.offlineDirectory} disabled={preparing} onChange={(event): void => setConfig({ ...config, offlineDirectory: event.target.value })} />
            <Button
              type="button"
              variant="outline"
              disabled={preparing}
              onClick={(): void => {
                void run(async (): Promise<void> => {
                  const selected = await window.harness!.chooseSpeechDirectory()
                  if (selected) setConfig({ ...config, offlineDirectory: selected })
                })
              }}
            >
              选择目录
            </Button>
          </div>
        </div>
      ) : null}
      <label className="flex flex-col gap-2 text-sm">
        识别语言
        <select
          aria-label="语音识别语言"
          className="border-input rounded-md border bg-transparent p-2"
          value={config.language}
          disabled={preparing || !status}
          onChange={(event): void => setConfig({ ...config, language: event.target.value as SpeechConfig['language'] })}
        >
          {Object.entries(labels).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <p className="text-xs break-all">目标位置：{config.source === 'offline' ? config.offlineDirectory || '请选择目录' : status?.cacheDirectory}</p>
      <ul className="text-muted-foreground space-y-1 text-xs">
        {status?.assets.map((asset) => (
          <li key={asset.name}>
            {asset.name} · {(asset.bytes / 1024 / 1024).toFixed(2)} MiB
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground text-xs">首次下载约 230.18 MiB。每个资源均按固定大小和 SHA-256 校验；完整缓存可复用。</p>
      {status?.phase === 'downloading' ? (
        <div>
          <progress className="w-full" aria-label="语音模型下载进度" value={status.completedBytes} max={status.totalBytes} />
          <p className="text-xs">
            {(status.completedBytes / 1024 / 1024).toFixed(1)} / {(status.totalBytes / 1024 / 1024).toFixed(1)} MiB
          </p>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={preparing || !status || status.phase === 'unsupported'}
          onClick={(): void => {
            void run(save)
          }}
        >
          保存语音设置
        </Button>
        <Button
          type="button"
          disabled={preparing || !status || status.phase === 'unsupported'}
          onClick={(): void => {
            void run(async (): Promise<void> => {
              cancelled.current = false
              await save()
              if (!cancelled.current) await window.harness!.prepareSpeech()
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
              cancelled.current = true
              void window.harness!.cancelSpeechPreparation().catch((error: unknown): void => setPanel({ message: error instanceof Error ? error.message : '取消失败' }))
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
              useSpeechView.setState({ status: await window.harness!.inspectSpeech() })
            })
          }}
        >
          刷新资源状态
        </Button>
      </div>
      {error || message || status?.error ? (
        <p role="alert" className="text-destructive text-sm">
          {error || message || status?.error} 可切换来源、修复离线资源或重试准备。
        </p>
      ) : null}
    </section>
  )
}
