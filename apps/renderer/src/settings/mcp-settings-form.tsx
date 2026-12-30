/** Presentational fields for the MCP server editor dialog. */

import type { McpBindingRow } from './mcp-settings-draft.ts'
import type { ReactElement } from 'react'
import { Field, FieldDescription, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Textarea } from '@workspace/ui/components/textarea'
import { SelectControl } from '@workspace/ui/composites/select-control'
import type { McpSettingsController } from './mcp-settings-state.ts'
import { SettingsDetails } from './settings-details.tsx'
import { SettingsStatusLine, SettingsSwitchRow, SettingsTextButton } from './settings-feedback.tsx'

interface BindingRowsProps {
  heading: string
  label: string
  addLabel: string
  rows: McpBindingRow[]
  disabled: boolean
  onAdd: () => void
  onUpdate: (id: string, patch: Partial<McpBindingRow>) => void
  onRemove: (id: string) => void
}

/** Editable key/value rows; secret rows keep saved values write-only and generate internal refs on save. */
const McpBindingRows = ({ heading, label, addLabel, rows, disabled, onAdd, onUpdate, onRemove }: BindingRowsProps): ReactElement => (
  <section aria-label={heading} className="settings-section">
    <div className="settings-section-head">
      <h3 className="settings-section-title">{heading}</h3>
      <SettingsTextButton disabled={disabled} onClick={onAdd}>
        {addLabel}
      </SettingsTextButton>
    </div>
    {rows.length ? (
      <div className="mcp-binding-rows">
        {rows.map((row, index) => (
          <div key={row.id} className="mcp-binding-row">
            <Input
              aria-label={`${label}名称 ${index + 1}`}
              placeholder="名称"
              maxLength={160}
              value={row.key}
              disabled={disabled}
              onChange={(event) => onUpdate(row.id, { key: event.target.value })}
            />
            <Input
              aria-label={`${label}值 ${index + 1}`}
              type={row.secret ? 'password' : 'text'}
              autoComplete="off"
              placeholder={row.stored && row.value === '' ? '已保存，留空保留' : row.secret ? '秘密值' : '值'}
              maxLength={8192}
              value={row.value}
              disabled={disabled}
              onChange={(event) => onUpdate(row.id, { value: event.target.value })}
            />
            <SelectControl
              ariaLabel={`${label}类型 ${index + 1}`}
              triggerClassName="mcp-binding-type"
              triggerSize="sm"
              value={row.secret ? 'secret' : 'plain'}
              disabled={disabled}
              options={[
                { value: 'plain', label: '普通值' },
                { value: 'secret', label: '秘密值' },
              ]}
              onValueChange={(value): void => onUpdate(row.id, { secret: value === 'secret' })}
            />
            <SettingsTextButton danger disabled={disabled} aria-label={`移除${label} ${index + 1}`} onClick={() => onRemove(row.id)}>
              移除
            </SettingsTextButton>
          </div>
        ))}
      </div>
    ) : null}
  </section>
)

const McpOAuthFields = ({ controller, disabled }: { controller: McpSettingsController; disabled: boolean }): ReactElement => {
  const { editor, savedServer, oauth, setOAuth } = controller
  const savedOAuth = Boolean(savedServer && savedServer.transport === 'streamable-http' && savedServer.oauth)
  const status = !savedOAuth ? '保存配置后可登录授权。' : !oauth.ready ? '保存当前配置后再登录授权。' : oauth.authorized ? '已授权' : '未授权'
  const explicitEndpoints = Boolean(editor.oauth.authorizationUrl.trim() && editor.oauth.tokenUrl.trim())
  return (
    <section aria-label="OAuth 授权" className="settings-section">
      <div className="settings-section-head">
        <h3 className="settings-section-title">OAuth 授权</h3>
        <span className="settings-row-actions">
          {savedOAuth && oauth.authorized ? (
            <SettingsTextButton danger disabled={disabled} onClick={() => void oauth.clear()}>
              清除授权
            </SettingsTextButton>
          ) : null}
          <SettingsTextButton disabled={disabled || !oauth.ready} onClick={() => void oauth.authorize()}>
            登录授权
          </SettingsTextButton>
        </span>
      </div>
      {oauth.error ? (
        <SettingsStatusLine error>{oauth.error}</SettingsStatusLine>
      ) : (
        <p role="status" className="settings-status-line">
          {status}
        </p>
      )}
      <SettingsDetails summary="OAuth 配置">
        <div className="settings-fields">
          <Field className="settings-field">
            <FieldLabel htmlFor="mcp-oauth-mode">客户端注册方式</FieldLabel>
            <SelectControl
              id="mcp-oauth-mode"
              ariaLabel="客户端注册方式"
              value={editor.oauth.mode}
              disabled={disabled}
              options={[
                { value: 'dcr', label: '自动发现并动态注册（DCR）' },
                { value: 'provided', label: '预置客户端 ID' },
                { value: 'cimd', label: 'CIMD 客户端元数据 URL' },
              ]}
              onValueChange={(value): void => {
                if (value === 'dcr' || value === 'provided' || value === 'cimd') setOAuth({ mode: value })
              }}
            />
          </Field>
          {editor.oauth.mode === 'dcr' ? null : (
            <Field className="settings-field">
              <FieldLabel htmlFor="mcp-oauth-client-id">{editor.oauth.mode === 'provided' ? '客户端 ID' : '客户端元数据 URL'}</FieldLabel>
              <Input
                id="mcp-oauth-client-id"
                required
                maxLength={2048}
                placeholder={editor.oauth.mode === 'provided' ? 'client_id' : 'https://client.example.com/metadata.json'}
                value={editor.oauth.clientId}
                disabled={disabled}
                onChange={(event) => setOAuth({ clientId: event.target.value })}
              />
            </Field>
          )}
          <SettingsSwitchRow
            id="mcp-oauth-discovery"
            label="自动发现 OAuth 端点"
            checked={editor.oauth.discovery && !explicitEndpoints}
            disabled={disabled || explicitEndpoints}
            onChange={(discovery) => setOAuth({ discovery })}
          />
          <div className="settings-field-grid">
            <Field className="settings-field">
              <FieldLabel htmlFor="mcp-oauth-authorization-url">授权端点 URL</FieldLabel>
              <Input
                id="mcp-oauth-authorization-url"
                type="url"
                maxLength={2048}
                placeholder="自动发现"
                value={editor.oauth.authorizationUrl}
                disabled={disabled}
                onChange={(event) => setOAuth({ authorizationUrl: event.target.value })}
              />
            </Field>
            <Field className="settings-field">
              <FieldLabel htmlFor="mcp-oauth-token-url">令牌端点 URL</FieldLabel>
              <Input
                id="mcp-oauth-token-url"
                type="url"
                maxLength={2048}
                placeholder="自动发现"
                value={editor.oauth.tokenUrl}
                disabled={disabled}
                onChange={(event) => setOAuth({ tokenUrl: event.target.value })}
              />
            </Field>
            <Field className="settings-field">
              <FieldLabel htmlFor="mcp-oauth-registration-url">注册端点 URL</FieldLabel>
              <Input
                id="mcp-oauth-registration-url"
                type="url"
                maxLength={2048}
                placeholder="自动发现（仅 DCR）"
                value={editor.oauth.registrationUrl}
                disabled={disabled}
                onChange={(event) => setOAuth({ registrationUrl: event.target.value })}
              />
            </Field>
            <Field className="settings-field">
              <FieldLabel htmlFor="mcp-oauth-resource">资源 URL</FieldLabel>
              <Input
                id="mcp-oauth-resource"
                type="url"
                maxLength={2048}
                placeholder="默认使用服务 URL"
                value={editor.oauth.resource}
                disabled={disabled}
                onChange={(event) => setOAuth({ resource: event.target.value })}
              />
            </Field>
          </div>
          <Field className="settings-field">
            <FieldLabel htmlFor="mcp-oauth-scopes">权限范围</FieldLabel>
            <Input
              id="mcp-oauth-scopes"
              maxLength={4096}
              placeholder="以空格分隔，可选"
              value={editor.oauth.scopes}
              disabled={disabled}
              onChange={(event) => setOAuth({ scopes: event.target.value })}
            />
            <FieldDescription>留空时使用服务端默认范围。</FieldDescription>
          </Field>
        </div>
      </SettingsDetails>
    </section>
  )
}

/** Connection, credentials and enable switch shared by add and edit dialogs. */
export const McpSettingsFields = ({ controller, disabled }: { controller: McpSettingsController; disabled: boolean }): ReactElement => {
  const { editor, setServerName, setTransport, setEnabled, setCommand, setArgs, setCwd, setUrl, setAuthMode, setBearer, clearBearer, addBindingRow, updateBindingRow, removeBindingRow } = controller
  return (
    <>
      <section aria-label="连接" className="settings-section">
        <h3 className="settings-section-title">连接</h3>
        <div className="settings-fields">
          <Field className="settings-field">
            <FieldLabel htmlFor="mcp-transport">连接方式</FieldLabel>
            <SelectControl
              id="mcp-transport"
              ariaLabel="连接方式"
              value={editor.transport}
              disabled={disabled || editor.editing !== null}
              options={[
                { value: 'stdio', label: 'stdio 本地进程' },
                { value: 'streamable-http', label: 'Streamable HTTP' },
              ]}
              onValueChange={(value): void => {
                if (value === 'stdio' || value === 'streamable-http') setTransport(value)
              }}
            />
          </Field>
          <Field className="settings-field">
            <FieldLabel htmlFor="mcp-name">服务名称</FieldLabel>
            <Input id="mcp-name" required maxLength={80} value={editor.serverName} disabled={disabled} onChange={(event) => setServerName(event.target.value)} />
          </Field>
          {editor.transport === 'stdio' ? (
            <>
              <Field className="settings-field">
                <FieldLabel htmlFor="mcp-command">启动命令</FieldLabel>
                <Input id="mcp-command" required maxLength={32768} value={editor.command} disabled={disabled} onChange={(event) => setCommand(event.target.value)} />
              </Field>
              <Field className="settings-field">
                <FieldLabel htmlFor="mcp-args">启动参数</FieldLabel>
                <Textarea id="mcp-args" rows={2} value={editor.args} placeholder={'每行一个参数'} disabled={disabled} onChange={(event) => setArgs(event.target.value)} />
              </Field>
              <Field className="settings-field">
                <FieldLabel htmlFor="mcp-cwd">工作目录</FieldLabel>
                <Input id="mcp-cwd" maxLength={32768} value={editor.cwd} placeholder="默认使用本机用户目录" disabled={disabled} onChange={(event) => setCwd(event.target.value)} />
              </Field>
            </>
          ) : (
            <>
              <Field className="settings-field">
                <FieldLabel htmlFor="mcp-url">服务 URL</FieldLabel>
                <Input
                  id="mcp-url"
                  type="url"
                  required
                  maxLength={2048}
                  value={editor.url}
                  placeholder="https://example.com/mcp"
                  disabled={disabled}
                  onChange={(event) => setUrl(event.target.value)}
                />
              </Field>
              <Field className="settings-field">
                <FieldLabel htmlFor="mcp-auth-mode">认证方式</FieldLabel>
                <SelectControl
                  id="mcp-auth-mode"
                  ariaLabel="认证方式"
                  value={editor.authMode}
                  disabled={disabled}
                  options={[
                    { value: 'none', label: '无认证' },
                    { value: 'bearer', label: 'Bearer Token' },
                    { value: 'oauth', label: 'OAuth' },
                    { value: 'headers', label: '自定义 Headers' },
                  ]}
                  onValueChange={(value): void => {
                    if (value === 'none' || value === 'bearer' || value === 'oauth' || value === 'headers') setAuthMode(value)
                  }}
                />
              </Field>
            </>
          )}
          <SettingsSwitchRow id="mcp-enabled" label="启用服务" checked={editor.enabled} disabled={disabled} onChange={setEnabled} />
        </div>
      </section>
      {editor.transport === 'stdio' ? (
        <McpBindingRows
          heading="环境变量"
          label="环境变量"
          addLabel="添加环境变量"
          rows={editor.env}
          disabled={disabled}
          onAdd={() => addBindingRow('env')}
          onUpdate={(id, patch) => updateBindingRow('env', id, patch)}
          onRemove={(id) => removeBindingRow('env', id)}
        />
      ) : editor.authMode === 'bearer' ? (
        <section aria-label="Bearer Token 认证" className="settings-section">
          <h3 className="settings-section-title">Bearer Token</h3>
          <div className="settings-fields">
            <Field className="settings-field">
              <FieldLabel htmlFor="mcp-bearer-token">Bearer Token</FieldLabel>
              <Input
                id="mcp-bearer-token"
                type="password"
                autoComplete="off"
                required={!editor.bearerStored && !editor.bearerCleared}
                maxLength={4096}
                value={editor.bearer}
                placeholder={editor.bearerStored && !editor.bearerCleared ? '留空保留已保存的 Token' : editor.bearerCleared ? '已清除，保存后移除' : '输入 Token'}
                disabled={disabled}
                onChange={(event) => setBearer(event.target.value)}
              />
            </Field>
            {editor.bearerStored && !editor.bearerCleared ? (
              <div className="settings-inline-actions">
                <SettingsTextButton danger disabled={disabled} onClick={clearBearer}>
                  清除 Token
                </SettingsTextButton>
              </div>
            ) : null}
            {editor.bearerCleared ? <p className="settings-status-line">Token 已清除，保存后移除认证请求头。</p> : null}
          </div>
        </section>
      ) : editor.authMode === 'headers' ? (
        <McpBindingRows
          heading="自定义 Headers"
          label="请求头"
          addLabel="添加请求头"
          rows={editor.headers}
          disabled={disabled}
          onAdd={() => addBindingRow('header')}
          onUpdate={(id, patch) => updateBindingRow('header', id, patch)}
          onRemove={(id) => removeBindingRow('header', id)}
        />
      ) : editor.authMode === 'oauth' ? (
        <McpOAuthFields controller={controller} disabled={disabled} />
      ) : null}
    </>
  )
}
