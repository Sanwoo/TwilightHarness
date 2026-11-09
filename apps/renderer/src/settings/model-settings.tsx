import { ModelPicker } from './model-picker.tsx'
import { CompactionSettings } from './compaction-settings.tsx'
import { useState, type ReactElement } from 'react'
import type { LocalSnapshot, ModelProvider } from '@workspace/contracts'
import { Button } from '@workspace/ui/components/button'
import { Input } from '@workspace/ui/components/input'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldGroup, FieldLabel, FieldSet, FieldLegend } from '@workspace/ui/components/field'
import { Select, SelectTrigger, SelectValue, SelectContent, SelectGroup, SelectItem } from '@workspace/ui/components/select'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { refreshLocalView } from '../app/local-state.ts'

const blank = (): ModelProvider => ({
  id: '',
  name: '',
  baseURL: '',
  api: 'openai-completions',
  models: [],
})

/** Saved secrets are write-only; the enclosing profile panel remounts when its scope changes. */
export const ModelSettings = ({ snapshot, busy }: { snapshot: LocalSnapshot; busy: boolean }): ReactElement => {
  const [provider, setProvider] = useState<ModelProvider>(blank)
  const [editing, setEditing] = useState(false)
  const [discovered, setDiscovered] = useState<string[] | null>(null)
  const [key, setKey] = useState('')
  const [memory, setMemory] = useState(!snapshot.protectedStorage)
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState('')
  const scope = { scopeId: snapshot.scopeId, generation: snapshot.generation }
  const run = async (action: () => Promise<unknown>): Promise<void> => {
    setPending(true)
    setMessage('')
    try {
      await action()
      await refreshLocalView()
    } catch {
      setMessage('操作未完成，请检查模型配置或手动输入模型 ID。')
    } finally {
      setPending(false)
    }
  }
  const reset = (): void => {
    setProvider(blank())
    setEditing(false)
    setDiscovered(null)
    setKey('')
  }
  const updateModel = (index: number, patch: Partial<ModelProvider['models'][number]>): void =>
    setProvider({ ...provider, models: provider.models.map((model, position) => (position === index ? { ...model, ...patch } : model)) })
  return (
    <FieldSet disabled={busy || pending} className="shrink-0 rounded-lg border p-4">
      <FieldLegend>模型接口</FieldLegend>
      <ModelPicker />
      {(snapshot.models.providers ?? []).map((saved) => (
        <div key={saved.id} className="flex flex-wrap items-center gap-2 rounded border p-2">
          <span className="min-w-0 flex-1 truncate">
            {saved.name} · {saved.catalog.models.length} 个模型 · {saved.hasKey ? '已配置 Key' : '未配置 Key'}
          </span>
          <Button
            variant="outline"
            onClick={(): void => {
              setProvider({
                id: saved.id,
                name: saved.name,
                api: saved.api,
                baseURL: saved.baseURL,
                models: saved.models,
                listing: saved.listing,
                modelsMaxAgeMs: saved.modelsMaxAgeMs,
                retryPolicy: saved.retryPolicy,
              })
              setDiscovered(null)
              setEditing(true)
              setKey('')
            }}
          >
            编辑
          </Button>
          <Button
            variant="outline"
            onClick={(): void => {
              void run(() => window.harness!.removeModelProvider({ ...scope, providerId: saved.id }))
            }}
          >
            删除
          </Button>
        </div>
      ))}
      <FieldGroup className="[container-type:normal] grid shrink-0 gap-3 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="provider-id">Provider ID</FieldLabel>
          <Input id="provider-id" value={provider.id} disabled={editing} onChange={(event) => setProvider({ ...provider, id: event.target.value })} />
        </Field>
        <Field>
          <FieldLabel htmlFor="provider-name">接口名称</FieldLabel>
          <Input id="provider-name" value={provider.name} onChange={(event) => setProvider({ ...provider, name: event.target.value })} />
        </Field>
        <Field className="sm:col-span-2">
          <FieldLabel htmlFor="provider-url">Base URL</FieldLabel>
          <Input id="provider-url" type="url" placeholder="https://example.com/v1" value={provider.baseURL} onChange={(event) => setProvider({ ...provider, baseURL: event.target.value })} />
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
        <Field className="sm:col-span-2">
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
        <FieldGroup key={index} className="[container-type:normal] grid shrink-0 gap-3 rounded border p-3 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor={`model-id-${index}`}>模型 ID {index + 1}</FieldLabel>
            <Input id={`model-id-${index}`} value={model.id} onChange={(event) => updateModel(index, { id: event.target.value, name: model.name === model.id ? event.target.value : model.name })} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`model-name-${index}`}>模型名称 {index + 1}</FieldLabel>
            <Input id={`model-name-${index}`} value={model.name} onChange={(event) => updateModel(index, { name: event.target.value })} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`model-context-${index}`}>上下文容量 {index + 1}</FieldLabel>
            <Input id={`model-context-${index}`} type="number" min={1} value={model.contextWindow} onChange={(event) => updateModel(index, { contextWindow: Number(event.target.value) })} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`model-output-${index}`}>最大输出 {index + 1}</FieldLabel>
            <Input id={`model-output-${index}`} type="number" min={1} value={model.maxTokens} onChange={(event) => updateModel(index, { maxTokens: Number(event.target.value) })} />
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
            <Button variant="outline" onClick={(): void => setProvider({ ...provider, models: provider.models.filter((_model, position) => position !== index) })}>
              移除模型
            </Button>
          ) : null}
        </FieldGroup>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          onClick={(): void => setProvider({ ...provider, models: [...provider.models, { id: '', name: '', contextWindow: 128000, maxTokens: 8192, input: ['text'], reasoning: false }] })}
        >
          添加模型
        </Button>
        <Button
          variant="outline"
          disabled={!provider.baseURL || !provider.id || provider.listing === false}
          onClick={(): void => {
            void run(async () => {
              const ids = await window.harness!.discoverModels({ ...scope, provider: { id: provider.id, name: provider.name, api: provider.api, baseURL: provider.baseURL }, ...(key ? { key } : {}) })
              setDiscovered(ids)
            })
          }}
        >
          获取模型列表
        </Button>
        <Button
          disabled={
            !provider.id ||
            !provider.name ||
            !provider.baseURL ||
            provider.models.some((model) => !model.id) ||
            (provider.listing === false && !provider.models.length) ||
            !Number.isInteger(provider.modelsMaxAgeMs ?? 600000) ||
            (provider.modelsMaxAgeMs ?? 600000) < 0 ||
            (provider.modelsMaxAgeMs ?? 600000) > 2147483647
          }
          onClick={(): void => {
            const secret = key
            setKey('')
            void run(async () => {
              await window.harness!.saveModelProvider({
                ...scope,
                provider: { ...provider, models: provider.models.map((model) => ({ ...model, name: model.name || model.id })) },
                ...(secret ? { key: secret } : {}),
                persistence: memory ? 'memory' : 'protected',
              })
              reset()
            })
          }}
        >
          保存接口
        </Button>
        {editing ? (
          <Button variant="outline" onClick={reset}>
            取消编辑
          </Button>
        ) : null}
      </div>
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
  )
}
