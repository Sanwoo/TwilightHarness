/**
 * Module: renderer/settings/web-settings-connection-fields
 * Responsibility: primary search service connection fields and credential controls.
 * Boundary: controlled presentational fields; draft ownership and saving stay in the settings controller.
 */
import type { ReactElement } from 'react'
import type { WebSearchConfig, WebSettings } from '@workspace/shared/capabilities'
import { webSearchConfigCredentialBinding } from '@workspace/shared/capabilities'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { isCustomHttpNoAuth } from './web-service-catalog.ts'
import { WebModelField, WebOfficialEndpointField } from './web-settings-provider-fields.tsx'

const WebEndpointField = ({
  config,
  saved,
  busy,
  setConfig,
}: {
  config: Extract<WebSearchConfig, { kind: 'custom-http' }>
  saved: WebSettings | null
  busy: boolean
  setConfig: (config: WebSearchConfig) => void
}): ReactElement => (
  <Field className="settings-field">
    <FieldLabel htmlFor="web-endpoint">搜索服务 URL</FieldLabel>
    <Input
      id="web-endpoint"
      type="url"
      value={config.baseURL}
      required
      maxLength={2048}
      placeholder="https://your-search.example.com/search"
      disabled={busy || !saved}
      onChange={(event) => setConfig({ ...config, baseURL: event.target.value })}
    />
  </Field>
)

const WebAuthField = ({
  config,
  saved,
  busy,
  setConfig,
  setKey,
}: {
  config: Extract<WebSearchConfig, { kind: 'custom-http' }>
  saved: WebSettings | null
  busy: boolean
  setConfig: (config: WebSearchConfig) => void
  setKey: (key: string) => void
}): ReactElement => (
  <Field className="settings-field">
    <FieldLabel htmlFor="web-auth">认证方式</FieldLabel>
    <SelectControl
      id="web-auth"
      value={config.auth}
      disabled={busy || !saved}
      options={[
        { value: 'bearer', label: 'Authorization: Bearer' },
        { value: 'x-api-key', label: 'x-api-key' },
        { value: 'none', label: '无认证' },
      ]}
      onValueChange={(value): void => {
        if (value === 'bearer' || value === 'x-api-key' || value === 'none') {
          setConfig({ ...config, auth: value })
          if (value === 'none') setKey('')
        }
      }}
    />
  </Field>
)

const WebCredentialFields = ({
  config,
  apiKey,
  saved,
  busy,
  setKey,
}: {
  config: Exclude<WebSearchConfig, { kind: 'keyless' }>
  apiKey: string
  saved: WebSettings | null
  busy: boolean
  setKey: (key: string) => void
}): ReactElement => {
  const sameSaved = saved !== null && saved.config.kind !== 'keyless' && webSearchConfigCredentialBinding(saved.config) === webSearchConfigCredentialBinding(config) ? saved : null
  const hasSavedKey = sameSaved?.hasKey === true
  return (
    <Field className="settings-field">
      <FieldLabel htmlFor="web-key">API Key</FieldLabel>
      <Input
        id="web-key"
        type="password"
        autoComplete="off"
        maxLength={4096}
        value={apiKey}
        disabled={busy || !saved}
        placeholder={hasSavedKey ? '留空保留已保存的 Key' : '输入 API Key'}
        onChange={(event) => setKey(event.target.value)}
      />
    </Field>
  )
}

/** Primary connection fields: credentials for managed APIs, model for official search, endpoint/auth for custom HTTP. */
export const WebConnectionFields = ({
  config,
  apiKey,
  saved,
  busy,
  setConfig,
  setKey,
}: {
  config: WebSearchConfig
  apiKey: string
  saved: WebSettings | null
  busy: boolean
  setConfig: (config: WebSearchConfig) => void
  setKey: (key: string) => void
}): ReactElement | null => {
  if (config.kind === 'keyless') return null
  const hosted = config.kind === 'anthropic-messages' || config.kind === 'openai-responses'
  const credentialHidden = isCustomHttpNoAuth(config)
  return (
    <>
      {hosted ? (
        <>
          <WebModelField config={config} saved={saved} busy={busy} setConfig={setConfig} />
          <WebOfficialEndpointField config={config} saved={saved} busy={busy} setConfig={setConfig} />
        </>
      ) : null}
      {config.kind === 'custom-http' ? (
        <>
          <WebEndpointField config={config} saved={saved} busy={busy} setConfig={setConfig} />
          <WebAuthField config={config} saved={saved} busy={busy} setConfig={setConfig} setKey={setKey} />
        </>
      ) : null}
      {credentialHidden ? null : <WebCredentialFields config={config} apiKey={apiKey} saved={saved} busy={busy} setKey={setKey} />}
    </>
  )
}
