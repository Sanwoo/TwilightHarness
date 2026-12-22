/**
 * Module: renderer/settings/model-provider-fields
 * Responsibility: provider connection fields and collapsed advanced provider settings.
 * Boundary: controlled form sections; save, preset and refresh actions are owned by ModelSettings.
 */
import type { ReactElement } from 'react'
import type { ModelProvider } from '@workspace/shared/capabilities'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'

interface ProviderFieldProps {
  provider: ModelProvider
  editing: boolean
  apiKey: string
  memory: boolean
  onProvider: (provider: ModelProvider) => void
  onKey: (key: string) => void
  onMemory: (memory: boolean) => void
}

const apiOptions = [
  { value: 'openai-completions', label: 'OpenAI Chat Completions' },
  { value: 'openai-responses', label: 'OpenAI Responses' },
  { value: 'anthropic-messages', label: 'Anthropic Messages' },
] as const

const ProviderIdentityFields = ({ provider, editing, onProvider }: Pick<ProviderFieldProps, 'provider' | 'editing' | 'onProvider'>): ReactElement => (
  <>
    <Field>
      <FieldLabel htmlFor="provider-id">Provider ID</FieldLabel>
      <Input id="provider-id" required readOnly={editing} value={provider.id} onChange={(event) => onProvider({ ...provider, id: event.target.value })} />
    </Field>
    <Field>
      <FieldLabel htmlFor="provider-name">接口名称</FieldLabel>
      <Input id="provider-name" required value={provider.name} onChange={(event) => onProvider({ ...provider, name: event.target.value })} />
    </Field>
  </>
)

const ProviderEndpointFields = ({ provider, onProvider, showHelp }: Pick<ProviderFieldProps, 'provider' | 'onProvider'> & { showHelp: boolean }): ReactElement => (
  <>
    <Field>
      <FieldLabel htmlFor="provider-url">Base URL</FieldLabel>
      <Input id="provider-url" required type="url" placeholder="https://api.example.com/v1" value={provider.baseURL} onChange={(event) => onProvider({ ...provider, baseURL: event.target.value })} />
      {showHelp ? <FieldDescription>兼容接口请填写对应的 OpenAI 或 Anthropic 路径。</FieldDescription> : null}
    </Field>
    <Field>
      <FieldLabel htmlFor="provider-api">API 协议</FieldLabel>
      <Select
        value={provider.api}
        onValueChange={(api): void => {
          if (api === 'openai-completions' || api === 'openai-responses' || api === 'anthropic-messages') onProvider({ ...provider, api })
        }}
      >
        <SelectTrigger id="provider-api" aria-label="API 协议">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {apiOptions.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  </>
)

const ProviderKeyFields = ({ editing, apiKey, memory, onKey, onMemory }: Pick<ProviderFieldProps, 'editing' | 'apiKey' | 'memory' | 'onKey' | 'onMemory'>): ReactElement => (
  <>
    <Field>
      <FieldLabel htmlFor="provider-key">API Key</FieldLabel>
      <Input id="provider-key" type="password" autoComplete="off" value={apiKey} placeholder={editing ? '留空保留已保存的 Key' : '输入 API Key'} onChange={(event) => onKey(event.target.value)} />
      <FieldDescription>API Key 只保存在本机。</FieldDescription>
    </Field>
    <Field orientation="horizontal">
      <Checkbox id="provider-memory" checked={memory} onCheckedChange={(checked): void => onMemory(checked === true)} />
      <FieldLabel htmlFor="provider-memory">仅本次会话使用</FieldLabel>
    </Field>
  </>
)

/** Primary connection path: credentials first, with endpoint fields only when the service is not a known preset. */
export const ModelProviderConnectionFields = ({ showEndpoint, ...props }: ProviderFieldProps & { showEndpoint: boolean }): ReactElement => (
  <FieldGroup className="model-connection-fields">
    {showEndpoint ? <ProviderEndpointFields provider={props.provider} onProvider={props.onProvider} showHelp /> : null}
    <ProviderKeyFields editing={props.editing} apiKey={props.apiKey} memory={props.memory} onKey={props.onKey} onMemory={props.onMemory} />
  </FieldGroup>
)

const ProviderRetryField = ({ provider, onProvider }: Pick<ProviderFieldProps, 'provider' | 'onProvider'>): ReactElement => (
  <Field className="model-field-wide">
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
          <SelectItem value="normal">普通 · 临时错误最多重试 5 次</SelectItem>
          <SelectItem value="always">持续重试直到成功或停止</SelectItem>
        </SelectGroup>
      </SelectContent>
    </Select>
    {provider.retryPolicy?.mode === 'always' ? <FieldDescription>每次重试都会重新请求模型并可能计费；鉴权或参数错误也会持续重试，可随时停止。</FieldDescription> : null}
  </Field>
)

const ProviderCatalogFields = ({ provider, onProvider }: Pick<ProviderFieldProps, 'provider' | 'onProvider'>): ReactElement => (
  <>
    <Field orientation="horizontal" className="model-field-wide">
      <Checkbox id="provider-listing" checked={provider.listing !== false} onCheckedChange={(checked): void => onProvider({ ...provider, listing: checked === true })} />
      <FieldLabel htmlFor="provider-listing">使用远端模型目录</FieldLabel>
    </Field>
    {provider.listing !== false ? (
      <Field className="model-field-wide">
        <FieldLabel htmlFor="provider-refresh">目录刷新间隔（秒，0 为仅访问时刷新）</FieldLabel>
        <Input
          id="provider-refresh"
          type="number"
          min={0}
          max={2147483}
          step="any"
          value={(provider.modelsMaxAgeMs ?? 600000) / 1000}
          onChange={(event): void => onProvider({ ...provider, modelsMaxAgeMs: Math.round(Number(event.target.value) * 1000) })}
        />
      </Field>
    ) : null}
  </>
)

/** Less frequent identity, endpoint, retry and catalog options kept collapsed by default in the provider detail view. */
export const ModelProviderAdvancedFields = ({
  provider,
  editing,
  onProvider,
  showEndpoint,
}: Pick<ProviderFieldProps, 'provider' | 'editing' | 'onProvider'> & { showEndpoint: boolean }): ReactElement => (
  <FieldGroup className="model-advanced-grid">
    {showEndpoint ? null : <ProviderEndpointFields provider={provider} onProvider={onProvider} showHelp={false} />}
    <ProviderIdentityFields provider={provider} editing={editing} onProvider={onProvider} />
    <ProviderRetryField provider={provider} onProvider={onProvider} />
    <ProviderCatalogFields provider={provider} onProvider={onProvider} />
  </FieldGroup>
)
