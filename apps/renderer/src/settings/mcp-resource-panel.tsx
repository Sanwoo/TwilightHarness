import type { McpResourceRequest } from '@workspace/shared/capabilities'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import type { ReactElement } from 'react'
import { SettingsStatusLine, SettingsTextButton } from './settings-feedback.tsx'

/** Read-only shared-resource browser for one selected MCP server. */
export const McpResourcePanel = ({
  editing,
  reading,
  uri,
  result,
  error,
  onUriChange,
  onRead,
  onCancel,
}: {
  editing: string
  reading: boolean
  uri: string
  result?: string
  error?: string
  onUriChange: (uri: string) => void
  onRead: (method: McpResourceRequest['method']) => void
  onCancel: () => void
}): ReactElement => (
  <section aria-label="共享资源" className="settings-section">
    <div className="settings-section-head">
      <h3 className="settings-section-title">共享资源 · {editing}</h3>
      <SettingsTextButton disabled={reading} onClick={() => onRead('resources/list')}>
        发现资源
      </SettingsTextButton>
    </div>
    <div className="settings-fields">
      <Field className="settings-field">
        <FieldLabel htmlFor="mcp-uri">资源 URI</FieldLabel>
        <Input id="mcp-uri" value={uri} placeholder="file:///…" onChange={(event) => onUriChange(event.target.value)} />
      </Field>
    </div>
    <div className="settings-inline-actions">
      <SettingsTextButton disabled={reading} onClick={() => onRead('resources/templates/list')}>
        资源模板
      </SettingsTextButton>
      <SettingsTextButton disabled={reading || !uri} onClick={() => onRead('resources/read')}>
        读取资源
      </SettingsTextButton>
      {reading ? <SettingsTextButton onClick={onCancel}>取消读取</SettingsTextButton> : null}
    </div>
    {result ? (
      <pre aria-label="MCP 资源结果" className="settings-code-block">
        {result}
      </pre>
    ) : null}
    {error ? <SettingsStatusLine error>{error}</SettingsStatusLine> : null}
  </section>
)
