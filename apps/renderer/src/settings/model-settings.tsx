import { ConfirmAction } from '../app/confirm-action.tsx'
import { useMutation } from '@tanstack/react-query'
import type { LocalSnapshot, ModelProvider } from '@workspace/shared'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { useState, type ReactElement } from 'react'
import { refreshLocalView } from '../app/local-state.ts'
import { localQueries } from '../app/query-client.ts'
import { CompactionSettings } from './compaction-settings.tsx'
import { ModelCatalogs, ModelPicker } from './model-picker.tsx'
import { createSessionDraft } from '../app/session-draft.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'

const modelSelection = createSessionDraft<{ id: string | null }>()
const modelDrafts = createSessionDraft<{ provider: ModelProvider; key: string; memory: boolean }>()

const blank = (): ModelProvider => ({
  id: '',
  name: '',
  baseURL: '',
  api: 'openai-completions',
  models: [],
})

/** Saved secrets are write-only; the enclosing profile panel remounts when its scope changes. */
export const ModelSettings = ({ snapshot, busy }: { snapshot: LocalSnapshot; busy: boolean }): ReactElement => {
  const selection = modelSelection.useDraft(snapshot, 'provider', { id: null })
  const savedProvider = snapshot.models.providers.find((provider) => provider.id === selection.value.id)
  const initialProvider: ModelProvider = savedProvider
    ? {
        id: savedProvider.id,
        name: savedProvider.name,
        api: savedProvider.api,
        baseURL: savedProvider.baseURL,
        models: savedProvider.models,
        listing: savedProvider.listing,
        modelsMaxAgeMs: savedProvider.modelsMaxAgeMs,
        retryPolicy: savedProvider.retryPolicy,
      }
    : blank()
  const draft = modelDrafts.useDraft(snapshot, JSON.stringify(selection.value.id), { provider: initialProvider, key: '', memory: !snapshot.protectedStorage })
  const { provider, key, memory } = draft.value
  const editing = selection.value.id !== null
  const setProvider = (provider: ModelProvider): void => draft.change({ provider })
  const setKey = (key: string): void => draft.change({ key })
  const setMemory = (memory: boolean): void => draft.change({ memory })
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null)
  const [discovered, setDiscovered] = useState<string[] | null>(null)
  const [validationError, setValidationError] = useState('')
  const scope = { scopeId: snapshot.scopeId, generation: snapshot.generation }
  const mutation = useMutation(
    {
      mutationFn: async (action: () => Promise<unknown>): Promise<void> => {
        await action()
        await refreshLocalView()
      },
      retry: false,
      networkMode: 'always',
    },
    localQueries,
  )
  const pending = mutation.isPending
  const message = validationError || (mutation.isError ? ipcErrorMessage(mutation.error, '操作未完成，请检查模型配置后重试。') : '')
  const run = mutation.mutate
  const reset = (): void => {
    draft.reset()
    selection.reset()
    setDiscovered(null)
    setValidationError('')
  }
  const updateModel = (index: number, patch: Partial<ModelProvider['models'][number]>): void =>
    setProvider({ ...provider, models: provider.models.map((model, position) => (position === index ? { ...model, ...patch } : model)) })
  return (
    <form
      aria-label="模型接口配置"
      onInvalidCapture={(event): void => {
        if (!(event.target instanceof HTMLInputElement)) return
        event.target.setAttribute('aria-invalid', 'true')
        event.target.closest('[data-slot="field"]')?.setAttribute('data-invalid', 'true')
        const details = event.target.closest('details')
        if (details) details.open = true
        setValidationError(`${event.target.labels?.[0]?.textContent ?? '配置字段'}：${event.target.validationMessage}`)
      }}
      onChange={(event): void => {
        if (!(event.target instanceof HTMLInputElement)) return
        event.target.removeAttribute('aria-invalid')
        event.target.closest('[data-slot="field"]')?.removeAttribute('data-invalid')
        setValidationError('')
      }}
      onSubmit={(event): void => {
        event.preventDefault()
        const submitted = draft.value
        run(async () => {
          await window.harness!.saveModelProvider({
            ...scope,
            provider: { ...provider, models: provider.models.map((model) => ({ ...model, name: model.name || model.id })) },
            ...(key ? { key } : {}),
            persistence: memory ? 'memory' : 'protected',
          })
          draft.reset(submitted)
          selection.reset(selection.value)
          setDiscovered(null)
        })
      }}
    >
      {removing ? (
        <ConfirmAction
          title={`删除模型接口“${removing.name}”？`}
          confirm="删除接口"
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            const target = removing.id
            setRemoving(null)
            run(async () => {
              await window.harness!.removeModelProvider({ ...scope, providerId: target })
              if (selection.value.id === target) reset()
            })
          }}
        />
      ) : null}
      <FieldSet disabled={busy || pending} className="@container/model-settings min-w-0 shrink-0">
        <FieldLegend>模型接口</FieldLegend>
        <ModelPicker showSettingsLink={false} />
        <ModelCatalogs />
        {snapshot.models.providers.map((saved) => (
          <div key={saved.id} className="flex flex-wrap items-center gap-2 rounded-lg border p-3">
            <span className="min-w-0 flex-1 truncate">
              {saved.name} · {saved.catalog.models.length} 个模型 · {saved.hasKey ? '已配置 Key' : '未配置 Key'}
            </span>
            <Button
              type="button"
              variant="outline"
              onClick={(): void => {
                selection.change({ id: saved.id })
                setDiscovered(null)
                setValidationError('')
              }}
            >
              编辑
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={(): void => {
                setRemoving({ id: saved.id, name: saved.name })
              }}
            >
              删除
            </Button>
          </div>
        ))}
        <FieldGroup className="grid shrink-0 gap-x-4 gap-y-6 @min-[560px]/model-settings:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="provider-id">Provider ID</FieldLabel>
            <Input id="provider-id" required value={provider.id} disabled={editing} onChange={(event) => setProvider({ ...provider, id: event.target.value })} />
          </Field>
          <Field>
            <FieldLabel htmlFor="provider-name">接口名称</FieldLabel>
            <Input id="provider-name" required value={provider.name} onChange={(event) => setProvider({ ...provider, name: event.target.value })} />
          </Field>
          <Field className="col-span-full">
            <FieldLabel htmlFor="provider-url">Base URL</FieldLabel>
            <Input
              id="provider-url"
              required
              type="url"
              placeholder="https://example.com/v1"
              value={provider.baseURL}
              onChange={(event) => setProvider({ ...provider, baseURL: event.target.value })}
            />
          </Field>
          <Field>
            <FieldLabel>API 协议</FieldLabel>
            <Select
              value={provider.api}
              onValueChange={(api): void => {
                if (api === 'openai-completions' || api === 'openai-responses' || api === 'anthropic-messages') setProvider({ ...provider, api })
              }}
            >
              <SelectTrigger aria-label="API 协议">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="openai-completions">OpenAI Chat Completions</SelectItem>
                  <SelectItem value="openai-responses">OpenAI Responses</SelectItem>
                  <SelectItem value="anthropic-messages">Anthropic Messages</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor="provider-key">API Key</FieldLabel>
            <Input id="provider-key" type="password" autoComplete="off" value={key} placeholder={editing ? '留空保留已保存的 Key' : ''} onChange={(event) => setKey(event.target.value)} />
          </Field>
          <Field className="col-span-full">
            <FieldLabel htmlFor="provider-retry-policy">模型请求重试</FieldLabel>
            <Select
              value={provider.retryPolicy?.mode ?? 'normal'}
              onValueChange={(mode): void => {
                if (mode === 'normal' || mode === 'always') setProvider({ ...provider, retryPolicy: { mode } })
              }}
            >
              <SelectTrigger id="provider-retry-policy" aria-label="模型请求重试">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="normal">Normal · 临时错误最多重试 5 次</SelectItem>
                  <SelectItem value="always">Always · 持续重试直到成功或停止</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
            {provider.retryPolicy?.mode === 'always' ? <p className="text-muted-foreground text-sm">每次重试都会重新请求模型并可能计费；鉴权或参数错误也会持续重试，可随时停止。</p> : null}
          </Field>
        </FieldGroup>
        <Field orientation="horizontal">
          <Checkbox id="provider-memory" checked={memory} onCheckedChange={(checked): void => setMemory(checked === true)} />
          <FieldLabel htmlFor="provider-memory">Key 仅保留在本次会话</FieldLabel>
        </Field>
        <Field orientation="horizontal">
          <Checkbox id="provider-listing" checked={provider.listing !== false} onCheckedChange={(checked): void => setProvider({ ...provider, listing: checked === true })} />
          <FieldLabel htmlFor="provider-listing">使用远端模型目录</FieldLabel>
        </Field>
        {provider.listing !== false ? (
          <Field>
            <FieldLabel htmlFor="provider-refresh">目录刷新间隔（秒，0 为仅访问时刷新）</FieldLabel>
            <Input
              id="provider-refresh"
              type="number"
              min={0}
              max={2147483}
              step={1}
              value={(provider.modelsMaxAgeMs ?? 600000) / 1000}
              onChange={(event): void => setProvider({ ...provider, modelsMaxAgeMs: Number(event.target.value) * 1000 })}
            />
          </Field>
        ) : null}
        <p className="text-muted-foreground text-sm">手工模型优先，按配置顺序显示；同 ID 的能力参数覆盖远端目录。</p>
        {provider.models.map((model, index) => (
          <FieldGroup key={index} className="grid shrink-0 gap-x-4 gap-y-6 rounded-xl border p-4 @min-[560px]/model-settings:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={`model-id-${index}`}>模型 ID {index + 1}</FieldLabel>
              <Input
                id={`model-id-${index}`}
                required
                value={model.id}
                onChange={(event) => updateModel(index, { id: event.target.value, name: model.name === model.id ? event.target.value : model.name })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`model-name-${index}`}>模型名称 {index + 1}</FieldLabel>
              <Input id={`model-name-${index}`} value={model.name} onChange={(event) => updateModel(index, { name: event.target.value })} />
            </Field>
            <Field>
              <FieldLabel htmlFor={`model-context-${index}`}>上下文容量 {index + 1}</FieldLabel>
              <Input
                id={`model-context-${index}`}
                type="number"
                required
                min={1}
                step={1}
                value={model.contextWindow}
                onChange={(event) => updateModel(index, { contextWindow: Number(event.target.value) })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`model-output-${index}`}>最大输出 {index + 1}</FieldLabel>
              <Input id={`model-output-${index}`} type="number" required min={1} step={1} value={model.maxTokens} onChange={(event) => updateModel(index, { maxTokens: Number(event.target.value) })} />
            </Field>
            <Field orientation="horizontal">
              <Checkbox
                id={`model-image-${index}`}
                checked={model.input.includes('image')}
                onCheckedChange={(checked): void => updateModel(index, { input: checked === true ? ['text', 'image'] : ['text'] })}
              />
              <FieldLabel htmlFor={`model-image-${index}`}>支持图片</FieldLabel>
            </Field>
            <Field orientation="horizontal">
              <Checkbox id={`model-reasoning-${index}`} checked={model.reasoning} onCheckedChange={(checked): void => updateModel(index, { reasoning: checked === true })} />
              <FieldLabel htmlFor={`model-reasoning-${index}`}>推理模型</FieldLabel>
            </Field>
            <CompactionSettings id={`model-compaction-${index}`} policy={model.compaction} change={(compaction): void => updateModel(index, { compaction })} />
            {provider.models.length > 0 ? (
              <Button type="button" variant="outline" onClick={(): void => setProvider({ ...provider, models: provider.models.filter((_model, position) => position !== index) })}>
                移除模型
              </Button>
            ) : null}
          </FieldGroup>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={(): void => setProvider({ ...provider, models: [...provider.models, { id: '', name: '', contextWindow: 128000, maxTokens: 8192, input: ['text'], reasoning: false }] })}
          >
            添加模型
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!provider.baseURL || !provider.id || provider.listing === false}
            onClick={(): void => {
              void run(async () => {
                const ids = await window.harness!.discoverModels({
                  ...scope,
                  provider: { id: provider.id, name: provider.name, api: provider.api, baseURL: provider.baseURL },
                  ...(key ? { key } : {}),
                })
                setDiscovered(ids)
              })
            }}
          >
            获取模型列表
          </Button>
          <Button disabled={provider.listing === false && !provider.models.length} type="submit">
            保存接口
          </Button>
          {editing ? (
            <Button type="button" variant="outline" onClick={reset}>
              取消编辑
            </Button>
          ) : null}
        </div>
        {provider.listing === false && !provider.models.length ? <p className="text-muted-foreground text-sm">未使用远端目录时，请先添加一个模型。</p> : null}
        {discovered ? (
          <p role="status" className="text-muted-foreground text-sm break-words">
            远端目录：{discovered.length ? discovered.join('、') : '暂无模型'}。保存接口后自动同步。
          </p>
        ) : null}
        {message ? (
          <Alert variant="destructive">
            <AlertDescription>{message}</AlertDescription>
          </Alert>
        ) : null}
      </FieldSet>
    </form>
  )
}
