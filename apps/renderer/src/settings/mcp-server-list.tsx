import type { McpServer, McpSettings } from '@workspace/shared/capabilities'
import { Switch } from '@workspace/ui/components/switch'
import type { ReactElement } from 'react'
import { mcpConnectionDiagnostic, mcpServerStatus, mcpServerStatusClass } from './mcp-connection-status.ts'
import { SettingsDetails } from './settings-details.tsx'
import { SettingsTextButton } from './settings-feedback.tsx'

type McpConnection = McpSettings['connections'][number]

/** Saved server inventory with direct enable/disable and row-to-dialog editing. */
export const McpServerList = ({
  servers,
  connections,
  busy,
  onEdit,
  onToggle,
}: {
  servers: McpServer[]
  connections: McpSettings['connections']
  busy: boolean
  onEdit: (server: McpServer) => void
  onToggle: (server: McpServer) => void
}): ReactElement => {
  if (!servers.length) return <p className="settings-status-line">尚未配置 MCP 服务。</p>
  return (
    <div className="settings-list">
      {servers.map((server) => {
        const state = connections.find((connection) => connection.serverName === server.serverName)
        const diagnostic = mcpConnectionDiagnostic(state)
        return (
          <div key={server.serverName} className="settings-list-row mcp-server-row">
            <button type="button" className="mcp-server-open" onClick={() => onEdit(server)}>
              <span className="settings-row-copy">
                <span className="settings-row-name">{server.serverName}</span>
                <span className={mcpServerStatusClass(state)}>{mcpServerStatus(server, state)}</span>
                {diagnostic ? (
                  <span className="settings-row-meta is-error" title={diagnostic}>
                    {diagnostic}
                  </span>
                ) : null}
              </span>
            </button>
            <div className="settings-row-actions">
              <Switch aria-label={`启用 ${server.serverName}`} checked={server.enabled} disabled={busy} onCheckedChange={() => onToggle(server)} />
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** Confirmed connection diagnostics, discovery disclosure and reconnect action for one saved server. */
export const McpConnectionSection = ({
  server,
  state,
  busy,
  onReconnect,
}: {
  server: McpServer
  state: McpConnection | undefined
  busy: boolean
  onReconnect: (server: McpServer) => void
}): ReactElement => {
  const diagnostic = mcpConnectionDiagnostic(state)
  return (
    <section aria-label="连接诊断" className="settings-section mcp-diagnostics">
      <div className="settings-section-head">
        <h3 className="settings-section-title">连接状态</h3>
        <SettingsTextButton disabled={busy || !server.enabled} onClick={() => onReconnect(server)}>
          重连
        </SettingsTextButton>
      </div>
      <p role="status" className={state?.phase === 'failed' ? 'settings-status-line is-error' : 'settings-status-line'}>
        {mcpServerStatus(server, state)}
      </p>
      {diagnostic ? (
        <p role="status" className="settings-status-line is-error">
          {diagnostic}
        </p>
      ) : null}
      {state?.tools.length ? (
        <SettingsDetails summary={`已发现工具（${state.tools.length}）`}>
          <ul className="settings-status-line flex flex-col gap-1" style={{ margin: 0, padding: 0, listStyle: 'none' }}>
            {state.tools.map((tool) => (
              <li key={tool.name}>
                <code>{tool.name}</code> · {tool.wireName}
              </li>
            ))}
          </ul>
        </SettingsDetails>
      ) : null}
    </section>
  )
}
