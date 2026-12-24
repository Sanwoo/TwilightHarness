/**
 * Module: renderer/settings/web-settings-connection-fields
 * Responsibility: primary search service connection fields and credential controls.
 * Boundary: controlled presentational fields; draft ownership and saving stay in the settings controller.
 */
import type { ReactElement } from 'react'
import type { WebSearchConfig, WebSettings } from '@workspace/shared/capabilities'
import { webSearchConfigCredentialBinding } from '@workspace/shared/capabilities'
import { Field, FieldDescription, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { isCustomHttpNoAuth } from './web-service-catalog.ts'
import { SettingsSwitchRow } from './settings-feedback.tsx'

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
    <Input id="web-endpoint" value={config.baseURL} required maxLength={2048} disabled={busy || !saved} onChange={(event) => setConfig({ ...config, baseURL: event.target.value })} />
    <FieldDescription>以 POST {'{"query":"..."}'} 调用此地址，返回 results 列表。仅向此地址发送搜索凭据。</FieldDescription>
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
          const credentialRef = value === 'none' && !/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(config.credentialRef) ? 'CUSTOM_SEARCH_API_KEY' : config.credentialRef
          setConfig({ ...config, auth: value, credentialRef })
          if (value === 'none') setKey('')
        }
      }}
    />
  </Field>
)

const credentialStatus = (sameSaved: WebSettings | null, hasSavedKey: boolean): string =>
  sameSaved?.persistence === 'memory' ? '现有凭据仅本次会话有效。' : hasSavedKey ? '现有凭据已由系统安全存储保护。' : '未保存搜索凭据。'

const WebCredentialFields = ({
  config,
  apiKey,
  memory,
  saved,
  busy,
  setKey,
  setMemory,
}: {
  config: Exclude<WebSearchConfig, { kind: 'keyless' }>
  apiKey: string
  memory: boolean
  saved: WebSettings | null
  busy: boolean
  setKey: (key: string) => void
  setMemory: (memory: boolean) => void
}): ReactElement => {
  const sameSaved = saved !== null && saved.config.kind !== 'keyless' && webSearchConfigCredentialBinding(saved.config) === webSearchConfigCredentialBinding(config) ? saved : null
  const hasSavedKey = sameSaved?.hasKey === true
  return (
    <>
      <Field className="settings-field">
        <FieldLabel htmlFor="web-key">API Key</FieldLabel>
        <Input
          id="web-key"
          type="password"
          autoComplete="off"
          maxLength={4096}
          value={apiKey}
          disabled={busy || !saved}
          placeholder={hasSavedKey ? '已保存；留空保留同一服务的凭据' : '填写搜索服务 API Key'}
          onChange={(event) => setKey(event.target.value)}
        />
        <FieldDescription>{credentialStatus(sameSaved, hasSavedKey)} API Key 只保存在本机。</FieldDescription>
      </Field>
      <SettingsSwitchRow
        id="web-memory"
        label="仅本次会话使用"
        description="不保存到本机，仅当前会话有效。"
        descriptionId="web-memory-description"
        checked={memory}
        disabled={busy || !saved?.protectedStorage}
        onChange={setMemory}
      />
    </>
  )
}

/** Primary connection fields: credentials for managed APIs, endpoint/auth for custom HTTP. */
export const WebConnectionFields = ({
  config,
  apiKey,
  memory,
  saved,
  busy,
  setConfig,
  setKey,
  setMemory,
}: {
  config: WebSearchConfig
  apiKey: string
  memory: boolean
  saved: WebSettings | null
  busy: boolean
  setConfig: (config: WebSearchConfig) => void
  setKey: (key: string) => void
  setMemory: (memory: boolean) => void
}): ReactElement | null => {
  if (config.kind === 'keyless') return null
  const credentialHidden = isCustomHttpNoAuth(config)
  return (
    <>
      {config.kind === 'custom-http' ? (
        <>
          <WebEndpointField config={config} saved={saved} busy={busy} setConfig={setConfig} />
          <WebAuthField config={config} saved={saved} busy={busy} setConfig={setConfig} setKey={setKey} />
        </>
      ) : null}
      {credentialHidden ? null : <WebCredentialFields config={config} apiKey={apiKey} memory={memory} saved={saved} busy={busy} setKey={setKey} setMemory={setMemory} />}
      {config.kind === 'anthropic-messages' || config.kind === 'openai-responses' ? <p className="settings-status-line">默认使用官方端点；可在高级选项中覆盖 Base URL、辅助模型与限额。</p> : null}
    </>
  )
}
