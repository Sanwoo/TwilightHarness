/**
 * Module: renderer/settings/web-settings-provider-fields
 * Responsibility: search service inventory and provider-specific connection/advanced controls.
 * Boundary: controlled presentational parts; draft ownership and saving stay in the settings controller.
 */
import type { ReactElement } from 'react'
import type { WebSearchConfig, WebSearchConfigKind, WebSettings } from '@workspace/shared/capabilities'
import { webDefaults } from '@workspace/shared/capabilities'
import { Field, FieldDescription, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { isCustomHttpNoAuth, webServiceGroups } from './web-service-catalog.ts'

/** Service inventory with grouped rows; a row opens the matching connection detail. */
export const WebSearchServiceList = ({ saved, busy, onOpen }: { saved: WebSettings | null; busy: boolean; onOpen: (kind: WebSearchConfigKind) => void }): ReactElement => (
  <>
    {webServiceGroups.map((group) => (
      <div key={group.label ?? group.options[0]?.kind}>
        {group.label ? <div className="settings-group-label">{group.label}</div> : null}
        <div className="settings-list">
          {group.options.map((option) => (
            <button
              key={option.kind}
              type="button"
              className={option.compact ? 'settings-list-row settings-compact-row' : 'settings-list-row'}
              disabled={busy || !saved}
              onClick={(): void => onOpen(option.kind)}
            >
              <span className="settings-row-copy">
                <span className="settings-row-name">{option.name}</span>
                {option.compact ? null : <span className="settings-row-meta">{option.meta}</span>}
              </span>
              {saved?.config.kind === option.kind ? <span className="settings-row-tag">当前</span> : null}
              <ChevronRight aria-hidden="true" className="settings-row-chevron" />
            </button>
          ))}
        </div>
      </div>
    ))}
  </>
)

const ModelField = ({ value, disabled, onChange }: { value: string; disabled: boolean; onChange: (value: string) => void }): ReactElement => (
  <Field className="settings-field">
    <FieldLabel htmlFor="web-model">搜索辅助模型</FieldLabel>
    <Input id="web-model" value={value} required maxLength={160} disabled={disabled} onChange={(event) => onChange(event.target.value)} />
  </Field>
)

const TokenField = ({ value, disabled, onChange }: { value: number; disabled: boolean; onChange: (value: number) => void }): ReactElement => (
  <Field className="settings-field">
    <FieldLabel htmlFor="web-tokens">最大输出 Token</FieldLabel>
    <Input id="web-tokens" type="number" min={1} max={65536} required value={value} disabled={disabled} onChange={(event) => onChange(Number(event.target.value))} />
  </Field>
)

const UsesField = ({ value, disabled, onChange }: { value: number; disabled: boolean; onChange: (value: number) => void }): ReactElement => (
  <Field className="settings-field">
    <FieldLabel htmlFor="web-uses">单次最多搜索次数</FieldLabel>
    <Input id="web-uses" type="number" min={1} max={20} required value={value} disabled={disabled} onChange={(event) => onChange(Number(event.target.value))} />
  </Field>
)

const WebBaseUrlField = ({
  config,
  saved,
  busy,
  setConfig,
}: {
  config: Extract<WebSearchConfig, { kind: 'anthropic-messages' | 'openai-responses' }>
  saved: WebSettings | null
  busy: boolean
  setConfig: (config: WebSearchConfig) => void
}): ReactElement => (
  <Field className="settings-field settings-field-wide">
    <FieldLabel htmlFor="web-url">搜索 API Base URL</FieldLabel>
    <Input id="web-url" value={config.baseURL} required maxLength={2048} disabled={busy || !saved} onChange={(event) => setConfig({ ...config, baseURL: event.target.value })} />
    <FieldDescription>仅向此地址发送搜索凭据，不会使用聊天模型的端点或 Key。修改地址或引用后需重新填写 Key。</FieldDescription>
  </Field>
)

const WebCredentialRefField = ({
  config,
  saved,
  busy,
  setConfig,
}: {
  config: Exclude<WebSearchConfig, { kind: 'keyless' }>
  saved: WebSettings | null
  busy: boolean
  setConfig: (config: WebSearchConfig) => void
}): ReactElement => (
  <Field className="settings-field settings-field-wide">
    <FieldLabel htmlFor="web-key-ref">API Key 引用</FieldLabel>
    <Input
      id="web-key-ref"
      value={config.credentialRef}
      required
      pattern="[A-Za-z][A-Za-z0-9_]{0,79}"
      disabled={busy || !saved}
      onChange={(event) => setConfig({ ...config, credentialRef: event.target.value })}
    />
    <FieldDescription>此 Profile 内独立保存的凭据名称，不自动读取同名环境变量。</FieldDescription>
  </Field>
)

const ProviderLimitNote = ({ kind }: { kind: WebSearchConfigKind }): ReactElement => (
  <p className="settings-status-line">
    {kind === 'anthropic-messages'
      ? `每次调用最多 ${webDefaults.maxQueries} 个查询、${webDefaults.maxResults} 条来源，限时 30 秒。每个查询消耗一次独立模型请求；辅助正文不作为检索来源。HTTP 抓取无需 Key，正文上限 5 MB / 100,000 字符，仅跟随同源重定向。`
      : kind === 'openai-responses'
        ? `每次调用最多 ${webDefaults.maxResults} 条来源，限时 30 秒。调用 Responses API 的 hosted web_search 工具；端点需支持该服务端工具，否则会返回明确错误。`
        : kind === 'custom-http'
          ? `每次调用最多 ${webDefaults.maxQueries} 个查询、${webDefaults.maxResults} 条来源，限时 30 秒。`
          : `使用 OpenCode 同源的 ${kind} 官方 API 端点与响应解析；无需填写 Base URL。每次最多 ${webDefaults.maxResults} 条来源。`}
  </p>
)

/** Collapsed advanced fields for one search service. */
export const WebAdvancedFields = ({
  config,
  saved,
  busy,
  setConfig,
}: {
  config: WebSearchConfig
  saved: WebSettings | null
  busy: boolean
  setConfig: (config: WebSearchConfig) => void
}): ReactElement | null => {
  if (config.kind === 'keyless') return null
  const disabled = busy || !saved
  const credentialHidden = isCustomHttpNoAuth(config)
  return (
    <details className="settings-details">
      <summary>
        <span>高级选项</span>
        <ChevronDown aria-hidden="true" className="settings-details-chevron" />
      </summary>
      <div className="settings-details-body">
        <div className="settings-field-grid">
          {config.kind === 'anthropic-messages' || config.kind === 'openai-responses' ? <WebBaseUrlField config={config} saved={saved} busy={busy} setConfig={setConfig} /> : null}
          {credentialHidden ? null : <WebCredentialRefField config={config} saved={saved} busy={busy} setConfig={setConfig} />}
          {config.kind === 'anthropic-messages' || config.kind === 'openai-responses' ? (
            <>
              <ModelField value={config.model} disabled={disabled} onChange={(model) => setConfig({ ...config, model })} />
              <TokenField value={config.maxTokens} disabled={disabled} onChange={(maxTokens) => setConfig({ ...config, maxTokens })} />
            </>
          ) : null}
          {config.kind === 'anthropic-messages' ? <UsesField value={config.maxUses} disabled={disabled} onChange={(maxUses) => setConfig({ ...config, maxUses })} /> : null}
        </div>
        <ProviderLimitNote kind={config.kind} />
      </div>
    </details>
  )
}
