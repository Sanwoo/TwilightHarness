/**
 * Module: renderer/settings/model-provider-fields
 * Responsibility: provider connection fields and collapsed advanced provider settings.
 * Boundary: controlled form sections; save, preset and refresh actions are owned by ModelSettings.
 */
import type { ReactElement } from 'react'
import type { ModelProvider } from '@workspace/shared/capabilities'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { SettingsSwitchRow } from './settings-feedback.tsx'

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
    <Field className="settings-field">
      <FieldLabel htmlFor="provider-id">Provider ID</FieldLabel>
      <Input id="provider-id" required readOnly={editing} value={provider.id} onChange={(event) => onProvider({ ...provider, id: event.target.value })} />
    </Field>
    <Field className="settings-field">
      <FieldLabel htmlFor="provider-name">接口名称</FieldLabel>
      <Input id="provider-name" required value={provider.name} onChange={(event) => onProvider({ ...provider, name: event.target.value })} />
    </Field>
  </>
)

const ProviderEndpointFields = ({ provider, onProvider, showHelp }: Pick<ProviderFieldProps, 'provider' | 'onProvider'> & { showHelp: boolean }): ReactElement => (
  <>
    <Field className="settings-field">
      <FieldLabel htmlFor="provider-url">Base URL</FieldLabel>
      <Input id="provider-url" required type="url" placeholder="https://api.example.com/v1" value={provider.baseURL} onChange={(event) => onProvider({ ...provider, baseURL: event.target.value })} />
      {showHelp ? <FieldDescription>兼容接口请填写对应的 OpenAI 或 Anthropic 路径。</FieldDescription> : null}
    </Field>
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
  </>
)

const ProviderKeyFields = ({ editing, apiKey, memory, onKey, onMemory }: Pick<ProviderFieldProps, 'editing' | 'apiKey' | 'memory' | 'onKey' | 'onMemory'>): ReactElement => (
  <>
    <Field className="settings-field">
      <FieldLabel htmlFor="provider-key">API Key</FieldLabel>
      <Input id="provider-key" type="password" autoComplete="off" value={apiKey} placeholder={editing ? '留空保留已保存的 Key' : '输入 API Key'} onChange={(event) => onKey(event.target.value)} />
      <FieldDescription>API Key 只保存在本机。</FieldDescription>
    </Field>
    <SettingsSwitchRow id="provider-memory" label="仅本次会话使用" description="不保存到本机，仅当前会话有效。" descriptionId="provider-memory-description" checked={memory} onChange={onMemory} />
  </>
)

/** Primary connection path: credentials first, with endpoint fields only when the service is not a known preset. */
export const ModelProviderConnectionFields = ({ showEndpoint, ...props }: ProviderFieldProps & { showEndpoint: boolean }): ReactElement => (
  <FieldGroup className="settings-fields">
    {showEndpoint ? <ProviderEndpointFields provider={props.provider} onProvider={props.onProvider} showHelp /> : null}
    <ProviderKeyFields editing={props.editing} apiKey={props.apiKey} memory={props.memory} onKey={props.onKey} onMemory={props.onMemory} />
  </FieldGroup>
)

/** Less frequent identity and endpoint options kept collapsed by default in the provider detail view. */
export const ModelProviderAdvancedFields = ({
  provider,
  editing,
  onProvider,
  showEndpoint,
}: Pick<ProviderFieldProps, 'provider' | 'editing' | 'onProvider'> & { showEndpoint: boolean }): ReactElement => (
  <FieldGroup className="settings-field-grid">
    {showEndpoint ? null : <ProviderEndpointFields provider={provider} onProvider={onProvider} showHelp={false} />}
    <ProviderIdentityFields provider={provider} editing={editing} onProvider={onProvider} />
  </FieldGroup>
)
