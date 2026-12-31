/**
 * Module: renderer/settings/model-provider-fields
 * Responsibility: direct provider connection fields for custom and official model services.
 * Boundary: controlled form fields; save, preset and refresh actions are owned by ModelSettings.
 */
import type { ReactElement } from 'react'
import type { ModelProvider } from '@workspace/shared/capabilities'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { validEndpoint } from './model-discovery.ts'

interface ProviderFieldProps {
  provider: ModelProvider
  editing: boolean
  apiKey: string
  onProvider: (provider: ModelProvider) => void
  onKey: (key: string) => void
}

const apiOptions = [
  { value: 'openai-completions', label: 'OpenAI 兼容' },
  { value: 'openai-responses', label: 'OpenAI Responses' },
  { value: 'anthropic-messages', label: 'Anthropic Messages' },
] as const

const ProviderNameField = ({ provider, onProvider }: Pick<ProviderFieldProps, 'provider' | 'onProvider'>): ReactElement => (
  <Field className="settings-field">
    <FieldLabel htmlFor="provider-name">接口名称</FieldLabel>
    <Input id="provider-name" maxLength={100} placeholder="自定义兼容接口" value={provider.name} onChange={(event) => onProvider({ ...provider, name: event.target.value })} />
  </Field>
)

const ProviderBaseUrlField = ({ provider, onProvider }: Pick<ProviderFieldProps, 'provider' | 'onProvider'>): ReactElement => {
  const invalid = provider.baseURL !== '' && !validEndpoint(provider.baseURL)
  return (
    <Field className="settings-field" data-invalid={invalid ? true : undefined}>
      <FieldLabel htmlFor="provider-url">Base URL</FieldLabel>
      <Input
        id="provider-url"
        required
        type="url"
        maxLength={2048}
        placeholder="https://api.example.com/v1"
        value={provider.baseURL}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={invalid ? 'provider-url-error' : undefined}
        onChange={(event) => onProvider({ ...provider, baseURL: event.target.value })}
      />
      {invalid ? (
        <FieldError id="provider-url-error" role="alert">
          请输入 http 或 https 的 Base URL，且不能包含账号、查询参数或锚点。
        </FieldError>
      ) : (
        <FieldDescription>兼容接口请填写对应的 OpenAI 或 Anthropic 路径。</FieldDescription>
      )}
    </Field>
  )
}

const ProviderApiField = ({ provider, onProvider }: Pick<ProviderFieldProps, 'provider' | 'onProvider'>): ReactElement => (
  <Field className="settings-field">
    <FieldLabel htmlFor="provider-api">API 协议</FieldLabel>
    <SelectControl
      id="provider-api"
      ariaLabel="API 协议"
      value={provider.api}
      options={apiOptions}
      onValueChange={(api): void => {
        if (api === 'openai-completions' || api === 'openai-responses' || api === 'anthropic-messages') onProvider({ ...provider, api })
      }}
    />
  </Field>
)

const ProviderKeyFields = ({ editing, apiKey, onKey }: Pick<ProviderFieldProps, 'editing' | 'apiKey' | 'onKey'>): ReactElement => (
  <Field className="settings-field">
    <FieldLabel htmlFor="provider-key">API Key</FieldLabel>
    <Input id="provider-key" type="password" autoComplete="off" value={apiKey} placeholder={editing ? '留空保留已保存的 Key' : '输入 API Key'} onChange={(event) => onKey(event.target.value)} />
  </Field>
)

/** Custom endpoints expose all connection fields directly; official providers keep API Key only. */
export const ModelProviderConnectionFields = ({ showEndpoint, ...props }: ProviderFieldProps & { showEndpoint: boolean }): ReactElement => (
  <FieldGroup className="settings-fields">
    {showEndpoint ? <ProviderNameField provider={props.provider} onProvider={props.onProvider} /> : null}
    {showEndpoint ? <ProviderBaseUrlField provider={props.provider} onProvider={props.onProvider} /> : null}
    <ProviderKeyFields editing={props.editing} apiKey={props.apiKey} onKey={props.onKey} />
    {showEndpoint ? <ProviderApiField provider={props.provider} onProvider={props.onProvider} /> : null}
  </FieldGroup>
)
