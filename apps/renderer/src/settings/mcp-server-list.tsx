import type { McpServer, McpSettings } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { ReactElement } from 'react'
import { mcpServerStatus } from './mcp-connection-status.ts'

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
          <button key={server.serverName} type="button" className="settings-list-row" onClick={() => onOpen(server)}>
            <span className="settings-row-copy">
              <span className="settings-row-name">{server.serverName}</span>
              <span className={metaClass}>{mcpServerStatus(server, state)}</span>
            </span>
            <ChevronRight aria-hidden="true" className="settings-row-chevron" />
          </button>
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
  <section aria-label="状态与工具" className="settings-section">
    <div className="settings-section-head">
      <h3 className="settings-section-title">状态与工具</h3>
      <Button type="button" variant="ghost" size="sm" className="settings-text-action" disabled={busy || !server.enabled} onClick={() => onReconnect(server)}>
        重连
      </Button>
    </div>
    <div className="settings-kv-list">
      <div className="settings-kv-row">
        <span className="settings-kv-key">连接状态</span>
        <span className="settings-kv-value">{mcpServerStatus(server, state)}</span>
      </div>
    </div>
    {state?.diagnostic ? (
      <p role="status" className="settings-status-line is-error">
        {state.diagnostic}
      </p>
    ) : null}
    {state?.tools.length ? (
      <details className="settings-details">
        <summary>
          <span>已发现工具</span>
          <ChevronDown aria-hidden="true" className="settings-details-chevron" />
        </summary>
        <div className="settings-details-body">
          <ul className="settings-status-line flex flex-col gap-1" style={{ margin: 0, padding: 0, listStyle: 'none' }}>
            {state.tools.map((tool) => (
              <li key={tool.name}>
                <code>{tool.name}</code> · {tool.wireName}
              </li>
            ))}
          </ul>
        </div>
      </details>
    ) : null}
  </section>
)
