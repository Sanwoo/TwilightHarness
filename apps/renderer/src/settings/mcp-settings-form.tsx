/** Presentational fields for editing one MCP server configuration. */

import type { ReactElement, ReactNode } from 'react'
import type { McpServer, McpSettings } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldDescription, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { SelectControl } from '@workspace/ui/components/select'
import { Textarea } from '@workspace/ui/components/textarea'
import { DraftConflict } from '../app/draft-conflict.tsx'
import { SettingsDetails } from './settings-details.tsx'
import { SettingsTextButton, SettingsQuietButton, SettingsSwitchRow } from './settings-feedback.tsx'

interface McpFormState {
  editing: string | null
  busy: boolean
  conflict: boolean
  saved: McpSettings | null
  config: McpServer
  args: string
  bindings: string
  secretRef: string
  secret: string
  memory: boolean
}

interface McpFormActions {
  setConfig: (config: McpServer) => void
  setArgs: (args: string) => void
  setBindings: (bindings: string) => void
  setSecretRef: (secretRef: string) => void
  setSecret: (secret: string) => void
  setMemory: (memory: boolean) => void
  onSubmit: () => void
  onRevoke: (secretRef: string) => void
  onCancel: () => void
  onReloadDraft: () => void
  onRebaseDraft: () => void
}

/** Server name and the transport-specific launch or endpoint fields. */
const McpConnectionFields = ({
  config,
  args,
  busy,
  setConfig,
  setArgs,
}: {
  config: McpServer
  args: string
  busy: boolean
  setConfig: (config: McpServer) => void
  setArgs: (args: string) => void
}): ReactElement => (
  <>
    <Field className="settings-field">
      <FieldLabel htmlFor="mcp-name">服务名称</FieldLabel>
      <Input id="mcp-name" required maxLength={80} value={config.serverName} disabled={busy} onChange={(event) => setConfig({ ...config, serverName: event.target.value })} />
    </Field>
    {config.transport === 'stdio' ? (
      <>
        <Field className="settings-field">
          <FieldLabel htmlFor="mcp-command">启动命令</FieldLabel>
          <Input id="mcp-command" required value={config.command} disabled={busy} onChange={(event) => setConfig({ ...config, command: event.target.value })} />
        </Field>
        <Field className="settings-field">
          <FieldLabel htmlFor="mcp-args">启动参数（每行一个）</FieldLabel>
          <Textarea id="mcp-args" value={args} disabled={busy} onChange={(event) => setArgs(event.target.value)} />
        </Field>
        <Field className="settings-field">
          <FieldLabel htmlFor="mcp-cwd">工作目录</FieldLabel>
          <Input
            id="mcp-cwd"
            value={config.cwd ?? ''}
            placeholder="默认使用本机用户目录"
            disabled={busy}
            onChange={(event) => {
              const next = { ...config }
              if (event.target.value) next.cwd = event.target.value
              else delete next.cwd
              setConfig(next)
            }}
          />
        </Field>
      </>
    ) : (
      <Field className="settings-field">
        <FieldLabel htmlFor="mcp-url">服务 URL</FieldLabel>
        <Input id="mcp-url" type="url" required value={config.url} disabled={busy} onChange={(event) => setConfig({ ...config, url: event.target.value })} />
      </Field>
    )}
  </>
)

/** Secret reference and value inputs plus stored-reference summary and revoke action. */
const McpCredentialFields = ({
  saved,
  busy,
  secretRef,
  secret,
  memory,
  setSecretRef,
  setSecret,
  setMemory,
  onRevoke,
}: {
  saved: McpSettings | null
  busy: boolean
  secretRef: string
  secret: string
  memory: boolean
  setSecretRef: (secretRef: string) => void
  setSecret: (secret: string) => void
  setMemory: (memory: boolean) => void
  onRevoke: (secretRef: string) => void
}): ReactElement => (
  <>
    <div className="settings-field-grid">
      <Field className="settings-field">
        <FieldLabel htmlFor="mcp-secret-ref">秘密引用名称</FieldLabel>
        <Input id="mcp-secret-ref" value={secretRef} disabled={busy} onChange={(event) => setSecretRef(event.target.value)} />
      </Field>
      <Field className="settings-field">
        <FieldLabel htmlFor="mcp-secret">秘密值</FieldLabel>
        <Input id="mcp-secret" type="password" autoComplete="off" placeholder="留空保留已保存的秘密" value={secret} disabled={busy} onChange={(event) => setSecret(event.target.value)} />
      </Field>
    </div>
    <div className="settings-checkline">
      <Checkbox
        id="mcp-memory"
        aria-label="仅本次会话使用"
        checked={memory || !saved?.protectedStorage}
        disabled={!saved?.protectedStorage || busy}
        onCheckedChange={(checked) => setMemory(checked === true)}
      />
      <label htmlFor="mcp-memory">仅本次会话使用</label>
    </div>
    <p className="settings-status-line">已保存引用：{saved?.secretRefs.join('、') || '无'}。留空保留；秘密值不会回传到界面。</p>
    <div className="settings-inline-actions">
      <SettingsTextButton disabled={busy || !saved?.secretRefs.includes(secretRef)} onClick={() => onRevoke(secretRef)} danger>
        撤销所选秘密
      </SettingsTextButton>
    </div>
  </>
)

const McpTransportField = ({
  config,
  busy,
  setConfig,
  setBindings,
}: {
  config: McpServer
  busy: boolean
  setConfig: (config: McpServer) => void
  setBindings: (bindings: string) => void
}): ReactElement => (
  <Field className="settings-field">
    <FieldLabel htmlFor="mcp-transport">传输方式</FieldLabel>
    <SelectControl
      id="mcp-transport"
      value={config.transport}
      disabled={busy}
      options={[
        { value: 'stdio', label: 'stdio' },
        { value: 'streamable-http', label: 'Streamable HTTP' },
      ]}
      onValueChange={(value) => {
        setConfig(
          value === 'stdio'
            ? { serverName: config.serverName, enabled: config.enabled, transport: 'stdio', command: '', args: [], env: {} }
            : { serverName: config.serverName, enabled: config.enabled, transport: 'streamable-http', url: '', headers: {} },
        )
        setBindings('{}')
      }}
    />
  </Field>
)

interface McpAdvancedProps {
  config: McpServer
  bindings: string
  busy: boolean
  setConfig: (config: McpServer) => void
  setBindings: (bindings: string) => void
}

const McpAdvancedFields = ({ config, bindings, busy, setConfig, setBindings }: McpAdvancedProps): ReactElement => (
  <>
    <McpTransportField config={config} busy={busy} setConfig={setConfig} setBindings={setBindings} />
    <Field className="settings-field">
      <FieldLabel htmlFor="mcp-bindings">{config.transport === 'stdio' ? 'Env' : 'Headers'}（JSON）</FieldLabel>
      <Textarea id="mcp-bindings" value={bindings} disabled={busy} style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }} onChange={(event) => setBindings(event.target.value)} />
      <FieldDescription>{'值使用 {"value":"普通值"} 或 {"secretRef":"引用名称"}；凭据必须使用引用。'}</FieldDescription>
    </Field>
    <SettingsSwitchRow id="mcp-enabled" label="保存后启用服务" checked={config.enabled} disabled={busy} onChange={(checked) => setConfig({ ...config, enabled: checked })} />
  </>
)

const McpAdvancedOptions = ({ config, bindings, busy, setConfig, setBindings }: McpAdvancedProps): ReactElement => (
  <SettingsDetails summary="高级选项">
    <McpAdvancedFields config={config} bindings={bindings} busy={busy} setConfig={setConfig} setBindings={setBindings} />
  </SettingsDetails>
)

/** Controlled MCP server form preserving draft inputs and confirmed save state. */
export const McpSettingsForm = ({ state, actions, children }: { state: McpFormState; actions: McpFormActions; children?: ReactNode }): ReactElement => {
  const { busy, conflict, saved, config, args, bindings, secretRef, secret, memory } = state
  const { setConfig, setArgs, setBindings, setSecretRef, setSecret, setMemory, onSubmit, onRevoke, onCancel, onReloadDraft, onRebaseDraft } = actions
  return (
    <form
      aria-label="MCP 服务详情"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <section aria-label="连接" className="settings-section">
        <h3 className="settings-section-title">连接</h3>
        <div className="settings-fields">
          <McpConnectionFields config={config} args={args} busy={busy} setConfig={setConfig} setArgs={setArgs} />
        </div>
      </section>
      <section aria-label="凭据" className="settings-section">
        <h3 className="settings-section-title">凭据</h3>
        <div className="settings-fields">
          <McpCredentialFields
            saved={saved}
            busy={busy}
            secretRef={secretRef}
            secret={secret}
            memory={memory}
            setSecretRef={setSecretRef}
            setSecret={setSecret}
            setMemory={setMemory}
            onRevoke={onRevoke}
          />
        </div>
      </section>
      {children}
      <McpAdvancedOptions config={config} bindings={bindings} busy={busy} setConfig={setConfig} setBindings={setBindings} />
      {conflict ? (
        <div className="settings-notice">
          <DraftConflict disabled={busy} reload={onReloadDraft} rebase={onRebaseDraft} />
        </div>
      ) : null}
      <div className="settings-form-actions">
        <Button type="submit" disabled={busy || !saved || conflict}>
          {busy ? '正在保存并关闭旧连接…' : '保存服务'}
        </Button>
        <SettingsQuietButton disabled={busy} onClick={onCancel}>
          取消
        </SettingsQuietButton>
      </div>
    </form>
  )
}
