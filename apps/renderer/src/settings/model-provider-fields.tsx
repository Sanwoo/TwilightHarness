/**
 * Module: renderer/settings/model-provider-fields
 * Responsibility: provider identity, endpoint, credential, retry and catalog settings fields.
 * Boundary: controlled form component; save and refresh are owned by ModelSettings.
 */
import type { ModelProvider } from '@workspace/shared/capabilities'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import type { ReactElement } from 'react'

interface ProviderFieldProps {
  provider: ModelProvider
  editing: boolean
  apiKey: string
  memory: boolean
  onProvider: (provider: ModelProvider) => void
  onKey: (key: string) => void
  onMemory: (memory: boolean) => void
}

const ProviderIdentityFields = ({ provider, editing, onProvider }: Pick<ProviderFieldProps, 'provider' | 'editing' | 'onProvider'>): ReactElement => (
  <>
    <Field>
      <FieldLabel htmlFor="provider-id">Provider ID</FieldLabel>
      <Input id="provider-id" required value={provider.id} disabled={editing} onChange={(event) => onProvider({ ...provider, id: event.target.value })} />
    </Field>
    <Field>
      <FieldLabel htmlFor="provider-name">接口名称</FieldLabel>
      <Input id="provider-name" required value={provider.name} onChange={(event) => onProvider({ ...provider, name: event.target.value })} />
    </Field>
    <Field className="col-span-full">
      <FieldLabel htmlFor="provider-url">Base URL</FieldLabel>
      <Input id="provider-url" required type="url" placeholder="https://example.com/v1" value={provider.baseURL} onChange={(event) => onProvider({ ...provider, baseURL: event.target.value })} />
    </Field>
  </>
)

const ProviderProtocolField = ({ provider, onProvider }: Pick<ProviderFieldProps, 'provider' | 'onProvider'>): ReactElement => (
  <Field>
    <FieldLabel>API 协议</FieldLabel>
    <Select
      value={provider.api}
      onValueChange={(api): void => {
        if (api === 'openai-completions' || api === 'openai-responses' || api === 'anthropic-messages') onProvider({ ...provider, api })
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
)

const ProviderCredentialField = ({ apiKey, editing, onKey }: Pick<ProviderFieldProps, 'apiKey' | 'editing' | 'onKey'>): ReactElement => (
  <Field>
    <FieldLabel htmlFor="provider-key">API Key</FieldLabel>
    <Input id="provider-key" type="password" autoComplete="off" value={apiKey} placeholder={editing ? '留空保留已保存的 Key' : ''} onChange={(event) => onKey(event.target.value)} />
  </Field>
)

const ProviderRetryField = ({ provider, onProvider }: Pick<ProviderFieldProps, 'provider' | 'onProvider'>): ReactElement => (
  <Field className="col-span-full">
    <FieldLabel htmlFor="provider-retry-policy">模型请求重试</FieldLabel>
    <Select
      value={provider.retryPolicy?.mode ?? 'normal'}
      onValueChange={(mode): void => {
        if (mode === 'normal' || mode === 'always') onProvider({ ...provider, retryPolicy: { mode } })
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
)

const ProviderCatalogFields = ({ provider, memory, onProvider, onMemory }: Pick<ProviderFieldProps, 'provider' | 'memory' | 'onProvider' | 'onMemory'>): ReactElement => (
  <>
    <Field orientation="horizontal">
      <Checkbox id="provider-memory" checked={memory} onCheckedChange={(checked): void => onMemory(checked === true)} />
      <FieldLabel htmlFor="provider-memory">Key 仅保留在本次会话</FieldLabel>
    </Field>
    <Field orientation="horizontal">
      <Checkbox id="provider-listing" checked={provider.listing !== false} onCheckedChange={(checked): void => onProvider({ ...provider, listing: checked === true })} />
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
          onChange={(event): void => onProvider({ ...provider, modelsMaxAgeMs: Number(event.target.value) * 1000 })}
        />
      </Field>
    ) : null}
  </>
)

/** Provider identity, endpoint, credential, retry and catalog controls for the model settings form. */
export const ModelProviderFields = ({ provider, editing, apiKey, memory, onProvider, onKey, onMemory }: ProviderFieldProps): ReactElement => (
  <>
    <FieldGroup className="grid shrink-0 gap-x-4 gap-y-6 @min-[560px]/model-settings:grid-cols-2">
      <ProviderIdentityFields provider={provider} editing={editing} onProvider={onProvider} />
      <ProviderProtocolField provider={provider} onProvider={onProvider} />
      <ProviderCredentialField apiKey={apiKey} editing={editing} onKey={onKey} />
      <ProviderRetryField provider={provider} onProvider={onProvider} />
    </FieldGroup>
    <ProviderCatalogFields provider={provider} memory={memory} onProvider={onProvider} onMemory={onMemory} />
  </>
)
