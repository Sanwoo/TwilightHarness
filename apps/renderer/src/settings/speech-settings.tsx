import { useMutation } from '@tanstack/react-query'
import type { SpeechConfig } from '@workspace/shared'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { useRef, useState, type ReactElement } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { localQueries } from '../app/query-client.ts'
import { useSpeechStatus, useSpeechView } from '../workbench/conversation/speech/speech-state.ts'
import { createSessionDraft } from '../app/session-draft.ts'
import { useLocalView } from '../app/local-state.ts'
import { DraftConflict } from '../app/draft-conflict.tsx'

const speechDrafts = createSessionDraft<{ revision: number; config: SpeechConfig }>()

const labels = { auto: '自动', zh: '普通话', en: '英语', ja: '日语', ko: '韩语', yue: '粤语' } as const
/** A static settings slot shows the download and destination before explicit preparation. */
export const SpeechSettings = (): ReactElement => {
  useSpeechStatus()
  const { status, error } = useSpeechView(useShallow((state) => ({ status: state.status, error: state.error })))
  const [message, setMessage] = useState('')
  const scope = useLocalView((state) => state.snapshot)
  const draft = speechDrafts.useDraft(scope, 'speech', { revision: status?.revision ?? -1, config: status?.config ?? { source: 'huggingface', offlineDirectory: '', language: 'auto' } })
  const { config } = draft.value
  const conflict = draft.edited && !!status && draft.value.revision !== status.revision
  const setConfig = (config: SpeechConfig): void => draft.change({ config })
  const cancelled = useRef(false)
  const { isPending: busy, mutate: run } = useMutation(
    {
      mutationFn: (action: () => Promise<unknown>): Promise<unknown> => action(),
      onMutate: (): void => setMessage(''),
      onError: (error: unknown): void => setMessage(error instanceof Error ? error.message : '语音操作失败，请重试。'),
      retry: false,
      networkMode: 'always',
    },
    localQueries,
  )
  const preparing = busy || status?.phase === 'downloading' || status?.phase === 'checking'
  const save = async (): Promise<void> => {
    await window.harness!.configureSpeech({ expectedRevision: draft.value.revision, config })
    draft.reset(draft.value)
  }
  return (
    <section aria-label="本地语音输入" className="settings-section" data-slot="speech-settings">
      <h2 className="text-lg font-medium">本地语音输入</h2>
      {conflict ? <DraftConflict disabled={preparing} reload={() => draft.reset()} rebase={() => draft.change({ revision: status!.revision })} /> : null}
      <p className="text-muted-foreground text-sm">每次最多录音 60 秒，仅在本机内存中处理。识别结果写入草稿后由你发送。</p>
      <p role="status" className="text-sm">
        {status
          ? `${status.phase === 'standby' ? '资源就绪' : status.phase === 'unsupported' ? '当前系统不可用' : status.stage || '尚未准备'} · ${status.worker === 'loading' ? '正在加载模型' : status.worker === 'ready' ? '模型已唤醒' : '模型未加载'}`
          : '正在读取语音资源…'}
      </p>
      <FieldGroup className="settings-form">
        <Field data-disabled={conflict || preparing || !status || status.phase === 'unsupported'}>
          <FieldLabel htmlFor="speech-source">资源来源</FieldLabel>
          <Select
            disabled={conflict || preparing || !status || status.phase === 'unsupported'}
            value={config.source}
            onValueChange={(source): void => setConfig({ ...config, source: source as SpeechConfig['source'] })}
          >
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
        {config.source === 'offline' ? (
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
                    const selected = await window.harness!.chooseSpeechDirectory()
                    if (selected) setConfig({ ...config, offlineDirectory: selected })
                  })
                }}
              >
                选择目录
              </Button>
            </div>
          </Field>
        ) : null}
        <Field data-disabled={preparing || !status}>
          <FieldLabel htmlFor="speech-language">识别语言</FieldLabel>
          <Select value={config.language} disabled={preparing || !status} onValueChange={(language): void => setConfig({ ...config, language: language as SpeechConfig['language'] })}>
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
      </FieldGroup>
      <p className="text-xs break-all">目标位置：{config.source === 'offline' ? config.offlineDirectory || '请选择目录' : status?.cacheDirectory}</p>
      <p className="text-muted-foreground text-xs">首次下载约 230 MiB，完整缓存可复用。</p>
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
          disabled={conflict || preparing || !status || status.phase === 'unsupported'}
          onClick={(): void => {
            void run(save)
          }}
        >
          保存语音设置
        </Button>
        <Button
          type="button"
          disabled={conflict || preparing || !status || status.phase === 'unsupported'}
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
              void window.harness!.cancelSpeechPreparation().catch((error: unknown): void => setMessage(error instanceof Error ? error.message : '取消失败'))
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
