/**
 * Module: renderer/settings/web-settings-provider-fields
 * Responsibility: search service selector and official hosted-search model field.
 * Boundary: controlled presentational parts; draft ownership and saving stay in the settings controller.
 */
import type { ReactElement } from 'react'
import type { WebSearchConfig, WebSearchConfigKind, WebSettings } from '@workspace/shared/capabilities'
import { webSearchOfficialBaseURL } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldDescription, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { SelectItem, SelectLabel } from '@workspace/ui/components/select'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { isWebSearchConfigKind, webServiceGroups } from './web-service-catalog.ts'

/** Search service picker grouped by default, official model search, own endpoint and third-party providers. */
export const WebServiceField = ({
  config,
  saved,
  busy,
  setKind,
}: {
  config: WebSearchConfig
  saved: WebSettings | null
  busy: boolean
  setKind: (kind: WebSearchConfigKind) => void
}): ReactElement => (
  <div className="settings-item-row">
    <label className="settings-row-name" htmlFor="web-service">
      搜索服务
    </label>
    <SelectControl
      id="web-service"
      ariaLabel="搜索服务"
      triggerClassName="settings-row-select"
      value={config.kind}
      disabled={busy || !saved}
      onValueChange={(value): void => {
        if (isWebSearchConfigKind(value)) setKind(value)
      }}
    >
      {webServiceGroups.flatMap((group) => [
        <SelectLabel key={`${group.label}-label`}>{group.label}</SelectLabel>,
        ...group.options.map((option) => (
          <SelectItem key={option.kind} value={option.kind}>
            {option.name}
          </SelectItem>
        )),
      ])}
    </SelectControl>
  </div>
)

/** Official hosted-search model kept on the primary connection path; only legacy custom endpoints reveal Base URL. */
export const WebModelField = ({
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
    <FieldLabel htmlFor="web-model">搜索模型</FieldLabel>
    <Input id="web-model" value={config.model} required maxLength={160} disabled={busy || !saved} onChange={(event) => setConfig({ ...config, model: event.target.value })} />
    <FieldDescription>需使用支持 hosted web_search 的模型。</FieldDescription>
  </Field>
)

/** Legacy migrated Messages configs may keep a custom endpoint; expose it so users can edit or restore the official endpoint. */
export const WebOfficialEndpointField = ({
  config,
  saved,
  busy,
  setConfig,
}: {
  config: Extract<WebSearchConfig, { kind: 'anthropic-messages' | 'openai-responses' }>
  saved: WebSettings | null
  busy: boolean
  setConfig: (config: WebSearchConfig) => void
}): ReactElement | null => {
  const official = webSearchOfficialBaseURL(config.kind)
  if (!official || config.baseURL === official) return null
  return (
    <Field className="settings-field settings-field-wide">
      <FieldLabel htmlFor="web-base-url">搜索 API Base URL</FieldLabel>
      <div className="flex gap-2">
        <Input id="web-base-url" type="url" value={config.baseURL} required maxLength={2048} disabled={busy || !saved} onChange={(event) => setConfig({ ...config, baseURL: event.target.value })} />
        <Button type="button" variant="outline" disabled={busy || !saved} onClick={() => setConfig({ ...config, baseURL: official })}>
          恢复官方端点
        </Button>
      </div>
      <FieldDescription>已保存的配置使用自定义端点；官方模型搜索默认使用官方端点。</FieldDescription>
    </Field>
  )
}
