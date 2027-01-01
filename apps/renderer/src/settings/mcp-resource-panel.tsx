import type { McpResourceRequest } from '@workspace/shared/capabilities'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import type { ReactElement } from 'react'
import { SettingsDetails } from './settings-details.tsx'
import { SettingsStatusLine, SettingsTextButton } from './settings-feedback.tsx'
import { PlainCodeBlock } from '../workbench/markdown/code-block-view.tsx'

/** Collapsed read-only shared-resource browser for one selected MCP server. */
export const McpResourcePanel = ({
  reading,
  uri,
  result,
  error,
  disabled: disabledInput,
  onUriChange,
  onRead,
  onCancel,
}: {
  reading: boolean
  uri: string
  result?: string
  error?: string
  disabled?: boolean
  onUriChange: (uri: string) => void
  onRead: (method: McpResourceRequest['method']) => void
  onCancel: () => void
}): ReactElement => {
  const disabled = disabledInput === undefined ? false : disabledInput
  return (
    <SettingsDetails summary="共享资源">
      <div className="settings-fields">
        <Field className="settings-field">
          <FieldLabel htmlFor="mcp-uri">资源 URI</FieldLabel>
          <Input id="mcp-uri" value={uri} placeholder="file:///…" disabled={disabled} onChange={(event) => onUriChange(event.target.value)} />
        </Field>
      </div>
      <div className="settings-inline-actions">
        <SettingsTextButton disabled={disabled || reading} onClick={() => onRead('resources/list')}>
          发现资源
        </SettingsTextButton>
        <SettingsTextButton disabled={disabled || reading} onClick={() => onRead('resources/templates/list')}>
          资源模板
        </SettingsTextButton>
        <SettingsTextButton disabled={disabled || reading || !uri} onClick={() => onRead('resources/read')}>
          读取资源
        </SettingsTextButton>
        {reading ? (
          <SettingsTextButton disabled={disabled} onClick={onCancel}>
            取消读取
          </SettingsTextButton>
        ) : null}
      </div>
      {result ? <PlainCodeBlock ariaLabel="MCP 资源结果" text={result} className="max-h-96 overflow-y-auto text-xs" /> : null}
      {error ? <SettingsStatusLine error>{error}</SettingsStatusLine> : null}
    </SettingsDetails>
  )
}
