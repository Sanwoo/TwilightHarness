/**
 * Module: renderer/plugins/plugin-manager-detail
 * Responsibility: installed plugin detail view with lifecycle controls, settings, resources and removal.
 * Boundary: view composition only; plugin authority, persistence and native confirmation remain in main and controller actions.
 */
import { Plug, Trash2 } from 'lucide-react'
import type { McpConnection, McpSettings, PluginAction, PluginManagerView, PluginReceipt, PluginRecord } from '@workspace/shared/capabilities'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { settleAsync } from '../app/async-result.ts'
import { useEffect, useState, type ReactElement } from 'react'
import { useLocalView } from '../app/local-state.ts'
import { desktopClient as settingsClient, getDesktopBridge } from '../app/clients/settings.ts'
import { desktopClient as pluginClient } from '../app/clients/plugins.ts'
import { Button } from '@workspace/ui/components/button'
import { Switch } from '@workspace/ui/components/switch'
import { PluginBackLink, PluginNotice } from './plugin-manager-parts.tsx'
import { pluginStatusLabel, pluginStatusTone } from './plugin-manager-state.ts'
import { pluginRecordId } from './plugin-manager-model.ts'

interface PluginDetailProps {
  record: PluginRecord
  active: PluginManagerView['active'][number] | undefined
  restartRequired: boolean
  disabled: boolean
  onAction: (request: PluginAction) => Promise<PluginReceipt | null>
  onUpdate: (record: PluginRecord) => void
  onBack: () => void
  onRemoved: () => void
}

const DetailHeading = ({ record, active, restartRequired, disabled, onAction, onUpdate, onBack }: Omit<PluginDetailProps, 'onRemoved'>): ReactElement => {
  const switchId = `plugin-enabled-${pluginRecordId(record)}`
  const status = pluginStatusLabel(record, active, restartRequired)
  const tone = pluginStatusTone(record, active, restartRequired)
  const displayName = record.manifest.interface?.displayName || record.manifest.id
  return (
    <>
      <PluginBackLink onBack={onBack} />
      <header className="plugin-detail-head">
        <span className="plugin-avatar">
          {safeAssetDataUrl(record.manifest.interface?.logoDataUrl) || safeAssetDataUrl(record.manifest.interface?.composerIconDataUrl) ? (
            <img className="plugin-avatar-image" src={safeAssetDataUrl(record.manifest.interface?.logoDataUrl) ?? safeAssetDataUrl(record.manifest.interface?.composerIconDataUrl)} alt="" />
          ) : (
            <Plug aria-hidden="true" />
          )}
        </span>
        <div className="plugin-detail-title">
          <div className="plugin-title-row">
            <h1 className="plugin-detail-name" data-plugin-heading tabIndex={-1}>
              {displayName}
            </h1>
            <span className="plugin-chip">v{record.manifest.version}</span>
          </div>
          <div className="plugin-detail-sub">
            <span className="plugin-status-line">
              <i className={`plugin-dot is-${tone}`} aria-hidden="true" />
              {status}
            </span>
            <span className="plugin-detail-source">{record.source}</span>
          </div>
          {record.manifest.interface?.shortDescription || record.manifest.description ? (
            <div className="plugin-detail-meta">{record.manifest.interface?.shortDescription || record.manifest.description}</div>
          ) : null}
          <div className="plugin-detail-meta">
            {record.packageName}
            {` · ${record.manifest.format}`}
            {record.contentDigest ? ` · 内容摘要 ${record.contentDigest.slice(0, 16)}…` : ''}
            {record.gitSha ? ` · Git commit ${record.gitSha.slice(0, 12)}…` : ''}
            {record.id && record.id !== record.manifest.id ? ` · ${record.id}` : ''}
          </div>
        </div>
        <div className="plugin-detail-actions">
          <span className="plugin-enable-control">
            <label htmlFor={switchId}>{record.enabled ? '已启用' : '已停用'}</label>
            <Switch
              id={switchId}
              className="plugin-switch"
              checked={record.enabled}
              disabled={disabled}
              aria-label={`启用插件 ${displayName}`}
              onCheckedChange={(checked): void => void onAction({ action: checked ? 'enable' : 'disable', pluginId: pluginRecordId(record) })}
            />
          </span>
          <Button type="button" variant="outline" size="sm" className="plugin-btn plugin-btn-sm" disabled={disabled} onClick={() => onUpdate(record)}>
            更新
          </Button>
        </div>
      </header>
    </>
  )
}

const DetailAgentComponents = ({ record, disabled, onAction }: Pick<PluginDetailProps, 'record' | 'disabled' | 'onAction'>): ReactElement | null => {
  const { skills, mcpServers, hooks, interface: metadata } = record.manifest
  const issues = record.compatibility ?? record.manifest.compatibility ?? []
  const hookTrustCurrent = !!hooks?.configHash && !!record.contentDigest && record.hookTrust?.digest === record.contentDigest && record.hookTrust.configHash === hooks.configHash
  const metadataLine = metadata ? [metadata.displayName, metadata.category, metadata.developerName].filter(Boolean).join(' · ') : ''
  return (
    <section className="plugin-detail-section" aria-label="Agent Plugins 组件">
      <h2 className="plugin-section-title">组件与兼容性</h2>
      {metadataLine || metadata?.longDescription ? (
        <div className="plugin-detail-meta">
          {metadataLine}
          {metadata?.longDescription ? `${metadataLine ? '：' : ''}${metadata.longDescription}` : ''}
        </div>
      ) : null}
      <div className="plugin-detail-meta">
        {skills.length ? `技能：${skills.join('、')} · ` : '未声明技能'}
        {mcpServers?.length ? ` MCP servers：${mcpServers.map((server) => `${server.serverName}（${server.transport}）`).join('、')}` : ' · 未声明 MCP server'}
        {hooks ? ` · Hooks（${hooks.events.join('、') || '已声明'}）` : ''}
      </div>
      {hooks ? (
        <div className="plugin-field">
          <div className="plugin-detail-meta">
            {hooks.entries?.length
              ? `Hooks：${hooks.entries.length} 个 handler · ${hookTrustCurrent ? '已信任并执行' : record.hookTrust ? '信任已失效，需要重新审核' : '未审核信任（不会执行）'}`
              : 'Hooks 未声明可执行 handler 或包含不支持的 prompt/agent hook。'}
            {hooks.files.length ? ` · 配置：${hooks.files.join('、')}` : ''}
          </div>
          {hooks.entries?.length ? (
            <ul className="plugin-flow-list" aria-label="Hooks 执行面">
              {hooks.entries.map((entry, index) => (
                <li key={`${entry.event}:${index}`}>
                  <span>
                    <strong>{entry.event}</strong>
                    {entry.matcher ? ` [${entry.matcher}]` : ''}（{entry.type}）：
                    {entry.type === 'command'
                      ? `${entry.command ?? ''}${entry.args?.length ? ` ${entry.args.join(' ')}` : ''}${entry.commandWindows ? ` · Windows: ${entry.commandWindows.command}${entry.commandWindows.args?.length ? ` ${entry.commandWindows.args.join(' ')}` : ''}` : ''}`
                      : `${entry.server ?? ''}/${entry.tool ?? ''}`}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          {hooks.entries?.length ? (
            <div className="plugin-source-actions">
              <Button
                type="button"
                size="sm"
                className="plugin-btn plugin-btn-sm"
                disabled={disabled || !record.enabled || hookTrustCurrent}
                onClick={() => void onAction({ action: 'trust-hooks', pluginId: pluginRecordId(record) })}
              >
                审核并信任 Hooks
              </Button>
              {record.hookTrust ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="plugin-btn plugin-btn-sm"
                  disabled={disabled}
                  onClick={() => void onAction({ action: 'revoke-hooks', pluginId: pluginRecordId(record) })}
                >
                  撤销信任
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {issues.length ? (
        <ul className="plugin-flow-list" aria-label="兼容性提示">
          {issues.map((item, index) => (
            <li key={`${item.component}:${index}`}>
              <span>
                <strong>{item.component}</strong>：{item.message}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}

const mcpPhaseLabel = (connection: McpConnection | undefined): string => {
  if (!connection) return '未连接'
  const labels: Record<McpConnection['phase'], string> = {
    disabled: '已停用',
    connecting: '连接中',
    connected: '已连接',
    reconnecting: '重连中',
    failed: '连接失败',
    closing: '关闭中',
  }
  return labels[connection.phase]
}

const safeAssetDataUrl = (value: string | undefined): string | undefined => (value && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : undefined)
const PluginMcpStatus = ({ record, disabled }: Pick<PluginDetailProps, 'record' | 'disabled'>): ReactElement | null => {
  const snapshot = useLocalView((state) => state.snapshot)
  const [mcpState, setMcpState] = useState<{ scopeId: string; pluginId: string; view: McpSettings } | null>(null)
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({})
  const [oauthSecretDrafts, setOauthSecretDrafts] = useState<Record<string, string>>({})
  const [oauthBusy, setOauthBusy] = useState<string | null>(null)
  const [oauthError, setOauthError] = useState<string | null>(null)
  const [secretError, setSecretError] = useState<string | null>(null)
  const [secretBusy, setSecretBusy] = useState<string | null>(null)
  const scopeId = snapshot?.scopeId
  const generation = snapshot?.generation
  const pluginId = pluginRecordId(record)
  const mcpView = mcpState && mcpState.scopeId === scopeId && mcpState.pluginId === pluginId ? mcpState.view : null
  useEffect(() => {
    if (!scopeId || !generation) return
    const bridge = getDesktopBridge()
    if (!bridge || typeof bridge.getMcpSettings !== 'function') return
    let active = true
    let timer: number | undefined
    const schedule = (value: McpSettings | null): void => {
      if (!active || document.hidden) return
      const pending = value?.pluginConnections?.some((connection) => connection.phase === 'connecting' || connection.phase === 'reconnecting') ?? false
      timer = window.setTimeout(load, pending ? 1000 : 5000)
    }
    const load = (): void => {
      if (!active || document.hidden) return
      if (timer !== undefined) window.clearTimeout(timer)
      timer = undefined
      try {
        void settingsClient.getMcpSettings({ scopeId, generation }).then(
          (value) => {
            if (!active) return
            setMcpState({ scopeId, pluginId, view: value })
            schedule(value)
          },
          (): void => {
            if (active) schedule(null)
          },
        )
      } catch {
        /* Preview/test bridges without MCP settings simply omit live status. */
        schedule(null)
      }
    }
    const onVisibility = (): void => {
      if (document.hidden) {
        if (timer !== undefined) window.clearTimeout(timer)
        timer = undefined
        return
      }
      load()
    }
    document.addEventListener('visibilitychange', onVisibility)
    load()
    return () => {
      active = false
      if (timer !== undefined) window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [scopeId, generation, pluginId])
  const servers = record.manifest.mcpServers ?? []
  if (!servers.length) return null
  const connections = mcpView?.pluginConnections ?? []
  const updateSecret = async (serverName: string, key: string, value: string | null): Promise<void> => {
    if (!scopeId || !generation) return
    const draftKey = `${scopeId}:${pluginId}:${serverName}.${key}`
    setSecretBusy(draftKey)
    setSecretError(null)
    const outcome = await settleAsync(() =>
      pluginClient.setPluginMcpSecret({
        operationId: crypto.randomUUID(),
        scopeId,
        generation,
        pluginId,
        ...(record.contentDigest ? { expectedDigest: record.contentDigest } : {}),
        serverName,
        key,
        value,
        persistence: 'protected',
      }),
    )
    if (outcome.ok) {
      setMcpState({ scopeId, pluginId, view: outcome.value })
      setSecretDrafts((current) => ({ ...current, [draftKey]: '' }))
    } else {
      setSecretError(ipcErrorMessage(outcome.error, '插件 MCP 秘密保存失败。'))
    }
    setSecretBusy(null)
  }
  const authorizeServer = async (server: NonNullable<PluginRecord['manifest']['mcpServers']>[number]): Promise<void> => {
    if (!scopeId || !generation) return
    setOauthBusy(server.serverName)
    setOauthError(null)
    const draftKey = `${scopeId}:${pluginId}:${server.serverName}`
    const clientSecret = oauthSecretDrafts[draftKey] ?? ''
    const outcome = await settleAsync(() =>
      pluginClient.authorizePluginMcp({
        operationId: crypto.randomUUID(),
        scopeId,
        generation,
        pluginId,
        serverName: server.serverName,
        ...(clientSecret ? { clientSecret } : {}),
      }),
    )
    if (outcome.ok) {
      setMcpState({ scopeId, pluginId, view: outcome.value })
      setOauthSecretDrafts((current) => ({ ...current, [draftKey]: '' }))
    } else {
      setOauthError(ipcErrorMessage(outcome.error, '插件 MCP OAuth 授权失败。'))
    }
    setOauthBusy(null)
  }
  const clearOAuth = async (serverName: string): Promise<void> => {
    if (!scopeId || !generation) return
    setOauthBusy(serverName)
    setOauthError(null)
    const outcome = await settleAsync(() => pluginClient.clearPluginMcpAuth({ scopeId, generation, pluginId, serverName }))
    if (outcome.ok) setMcpState({ scopeId, pluginId, view: outcome.value })
    else setOauthError(ipcErrorMessage(outcome.error, '插件 MCP OAuth 清除失败。'))
    setOauthBusy(null)
  }
  return (
    <section className="plugin-detail-section" aria-label="MCP 连接状态">
      <h2 className="plugin-section-title">MCP 连接状态</h2>
      <ul className="plugin-flow-list">
        {servers.map((server) => {
          const connection = connections.find((row) => row.serverName === server.serverName)
          const bindings = server.transport === 'stdio' ? (server.env ?? {}) : (server.headers ?? {})
          const secretKeys = Object.keys(bindings)
          return (
            <li key={server.serverName}>
              <span>
                <strong>{server.serverName}</strong>（{server.transport}）：{mcpPhaseLabel(connection)}
                {connection?.diagnostic ? ` · ${connection.diagnostic}` : ''}
                {connection?.tools.length ? ` · 工具：${connection.tools.map((tool) => tool.wireName).join('、')}` : ''}
              </span>
              {server.oauth ? (
                <div className="plugin-field">
                  <label className="plugin-field-label" htmlFor={`plugin-oauth-secret-${server.serverName}`}>
                    OAuth 授权（{server.oauth.client.mode}）
                  </label>
                  <div className="plugin-source-actions">
                    <input
                      id={`plugin-oauth-secret-${server.serverName}`}
                      className="plugin-input plugin-mono-input"
                      type="password"
                      autoComplete="off"
                      placeholder="客户端密钥（若服务商要求）"
                      value={oauthSecretDrafts[`${scopeId ?? ''}:${pluginId}:${server.serverName}`] ?? ''}
                      disabled={disabled || oauthBusy === server.serverName}
                      onChange={(event) => {
                        const draftKey = `${scopeId ?? ''}:${pluginId}:${server.serverName}`
                        setOauthSecretDrafts((current) => ({ ...current, [draftKey]: event.target.value }))
                      }}
                    />
                    <Button type="button" size="sm" className="plugin-btn plugin-btn-sm" disabled={disabled || oauthBusy === server.serverName} onClick={() => void authorizeServer(server)}>
                      授权连接
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="plugin-btn plugin-btn-sm"
                      disabled={disabled || oauthBusy === server.serverName}
                      onClick={() => void clearOAuth(server.serverName)}
                    >
                      清除授权
                    </Button>
                  </div>
                </div>
              ) : null}
              {secretKeys.map((key) => {
                const configuredKey = `${server.serverName}.${key}`
                const draftKey = `${scopeId ?? ''}:${pluginId}:${configuredKey}`
                const configured = (record.mcpSecretKeys ?? []).includes(configuredKey)
                return (
                  <div key={draftKey} className="plugin-field">
                    <label className="plugin-field-label" htmlFor={`plugin-secret-${draftKey}`}>
                      {key} {configured ? '（已配置秘密）' : '（包内公开字面量）'}
                    </label>
                    <div className="plugin-source-actions">
                      <input
                        id={`plugin-secret-${draftKey}`}
                        className="plugin-input plugin-mono-input"
                        type="password"
                        autoComplete="off"
                        placeholder={configured ? '输入新值可替换' : '输入秘密值'}
                        value={secretDrafts[draftKey] ?? ''}
                        disabled={disabled || secretBusy === draftKey}
                        onChange={(event) => setSecretDrafts((current) => ({ ...current, [draftKey]: event.target.value }))}
                      />
                      <Button
                        type="button"
                        size="sm"
                        className="plugin-btn plugin-btn-sm"
                        disabled={disabled || secretBusy === draftKey || !(secretDrafts[draftKey] ?? '')}
                        onClick={() => void updateSecret(server.serverName, key, secretDrafts[draftKey] ?? '')}
                      >
                        保存秘密
                      </Button>
                      {configured ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="plugin-btn plugin-btn-sm"
                          disabled={disabled || secretBusy === draftKey}
                          onClick={() => void updateSecret(server.serverName, key, null)}
                        >
                          清除秘密
                        </Button>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </li>
          )
        })}
      </ul>
      {secretError ? (
        <div role="alert" className="plugin-field-help">
          {secretError}
        </div>
      ) : null}
      {oauthError ? (
        <div role="alert" className="plugin-field-help">
          {oauthError}
        </div>
      ) : null}
    </section>
  )
}

/** Installed plugin detail with lifecycle controls, settings, collapsible resources and native-confirmed removal. */
export const PluginManagerDetail = ({ record, active, restartRequired, disabled, onAction, onUpdate, onBack, onRemoved }: PluginDetailProps): ReactElement => {
  const [removeData, setRemoveData] = useState(false)
  const [retainCredentials, setRetainCredentials] = useState(false)
  const remove = async (): Promise<void> => {
    const receipt = await onAction({
      action: 'remove',
      pluginId: pluginRecordId(record),
      ...(removeData ? { removeData: true } : {}),
      ...(retainCredentials ? { retainCredentials: true } : {}),
    })
    if (receipt && !receipt.error) onRemoved()
  }
  return (
    <section className="plugin-page plugin-page-narrow plugin-detail" aria-label={`插件 ${record.manifest.id}`}>
      <DetailHeading record={record} active={active} restartRequired={restartRequired} disabled={disabled} onAction={onAction} onUpdate={onUpdate} onBack={onBack} />
      {restartRequired ? (
        <div className="plugin-detail-banner">
          <PluginNotice tone="warn" icon="warn">
            <strong>需重启应用后生效。</strong>
            已保存 v{record.manifest.version}
            {active ? `，当前运行 v${active.version}` : ''}。重启应用前，下面仍显示当前运行版本的能力。
          </PluginNotice>
        </div>
      ) : null}
      {record.reason ? (
        <div className="plugin-detail-banner">
          <PluginNotice tone="danger" icon="danger" role="alert">
            <strong>插件不可用。</strong>
            {record.reason}
          </PluginNotice>
        </div>
      ) : null}
      <DetailAgentComponents record={record} disabled={disabled} onAction={onAction} />
      <PluginMcpStatus record={record} disabled={disabled} />
      <div className="plugin-danger-zone">
        <span>
          移除后，插件及其设置将不再加载；缓存会被清理，插件数据默认保留。
          <label className="plugin-enable-control" htmlFor={`plugin-retain-credentials-${pluginRecordId(record)}`}>
            <input
              id={`plugin-retain-credentials-${pluginRecordId(record)}`}
              type="checkbox"
              className="plugin-switch"
              checked={retainCredentials}
              disabled={disabled}
              onChange={(event) => setRetainCredentials(event.target.checked)}
            />
            保留已保存的 MCP 凭据与 OAuth 授权（默认清除）
          </label>
          <label className="plugin-enable-control" htmlFor={`plugin-remove-data-${pluginRecordId(record)}`}>
            <input
              id={`plugin-remove-data-${pluginRecordId(record)}`}
              type="checkbox"
              className="plugin-switch"
              checked={removeData}
              disabled={disabled}
              onChange={(event) => setRemoveData(event.target.checked)}
            />
            同时删除插件数据（PLUGIN_DATA）
          </label>
        </span>
        <Button type="button" variant="ghost" size="sm" className="plugin-danger-link" disabled={disabled} onClick={() => void remove()}>
          <Trash2 aria-hidden="true" />
          移除插件…
        </Button>
      </div>
    </section>
  )
}
