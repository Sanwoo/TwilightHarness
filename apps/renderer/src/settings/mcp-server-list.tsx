import type { McpServer, McpSettings } from '@workspace/shared/capabilities'
import type { ReactElement } from 'react'
import { mcpServerStatus } from './mcp-connection-status.ts'
import { SettingsDetails } from './settings-details.tsx'
import { SettingsTextButton } from './settings-feedback.tsx'
import { SettingsListRow } from './settings-list-row.tsx'

type McpConnection = McpSettings['connections'][number]

/** Presentational server inventory; a row opens the single-column server detail view. */
export const McpServerList = ({ servers, connections, onOpen }: { servers: McpServer[]; connections: McpSettings['connections']; onOpen: (server: McpServer) => void }): ReactElement => {
  if (!servers.length) return <p className="settings-status-line">尚未配置服务，默认不建立连接。</p>
  return (
    <div className="settings-list">
      {servers.map((server) => {
        const state = connections.find((connection) => connection.serverName === server.serverName)
        const metaClass = state?.phase === 'failed' ? 'settings-row-meta is-error' : state?.phase === 'reconnecting' ? 'settings-row-meta is-warning' : 'settings-row-meta'
        return (
          <SettingsListRow
            key={server.serverName}
            onSelect={() => onOpen(server)}
            content={
              <>
                <span className="settings-row-name">{server.serverName}</span>
                <span className={metaClass}>{mcpServerStatus(server, state)}</span>
              </>
            }
          />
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
}): ReactElement => (
  <section aria-label="连接诊断" className="settings-section mcp-diagnostics">
    <div className="settings-section-head">
      <h3 className="settings-section-title">连接诊断</h3>
      <SettingsTextButton disabled={busy || !server.enabled} onClick={() => onReconnect(server)}>
        重连
      </SettingsTextButton>
    </div>
    {state?.diagnostic ? (
      <p role="status" className="settings-status-line is-error">
        {state.diagnostic}
      </p>
    ) : null}
    {state?.tools.length ? (
      <SettingsDetails summary="已发现工具">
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
