import type { McpServer, McpSettings } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import type { ReactElement } from 'react'

const mcpConnectionPhases = { disabled: '已停用', connecting: '连接中', connected: '已连接', reconnecting: '等待重连', failed: '连接失败', closing: '关闭中' }

interface McpServerEntryProps {
  server: McpServer
  state: McpSettings['connections'][number] | undefined
  busy: boolean
  onEdit: (server?: McpServer) => void
  onToggle: (server: McpServer) => void
  onReconnect: (server: McpServer) => void
  onRemove: (server: McpServer) => void
}

const McpServerEntry = ({ server, state, busy, onEdit, onToggle, onReconnect, onRemove }: McpServerEntryProps): ReactElement => (
  <div className="rounded-md border p-3">
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="ghost" onClick={() => onEdit(server)}>
        {server.serverName}
      </Button>
      <span role="status" className="text-sm">
        {state ? mcpConnectionPhases[state.phase] : '已停用'} · {state?.tools.length ?? 0} 个工具{state?.attempt ? ` · 重连 ${state.attempt}/10` : ''}
      </span>
      <Button variant="outline" disabled={busy} onClick={() => onToggle(server)}>
        {server.enabled ? '停用' : '启用'}
      </Button>
      <Button variant="outline" disabled={busy || !server.enabled} onClick={() => onReconnect(server)}>
        重连
      </Button>
      <Button variant="ghost" disabled={busy} onClick={() => onRemove(server)}>
        移除
      </Button>
    </div>
    {state?.diagnostic ? (
      <p role="status" className="text-destructive mt-2 text-sm">
        {state.diagnostic}
      </p>
    ) : null}
    {state?.tools.length ? (
      <details className="mt-2 text-sm">
        <summary>已发现工具</summary>
        <ul className="mt-2 flex flex-col gap-1">
          {state.tools.map((tool) => (
            <li key={tool.name}>
              <code>{tool.name}</code> · {tool.wireName}
            </li>
          ))}
        </ul>
      </details>
    ) : null}
  </div>
)

/** Presentational server inventory; mutations stay in the settings container and re-read confirmed state. */
export const McpServerList = ({
  servers,
  connections,
  busy,
  onEdit,
  onToggle,
  onReconnect,
  onRemove,
}: {
  servers: McpServer[]
  connections: McpSettings['connections']
  busy: boolean
  onEdit: (server?: McpServer) => void
  onToggle: (server: McpServer) => void
  onReconnect: (server: McpServer) => void
  onRemove: (server: McpServer) => void
}): ReactElement =>
  servers.length ? (
    <>
      {servers.map((server) => (
        <McpServerEntry
          key={server.serverName}
          server={server}
          state={connections.find((connection) => connection.serverName === server.serverName)}
          busy={busy}
          onEdit={onEdit}
          onToggle={onToggle}
          onReconnect={onReconnect}
          onRemove={onRemove}
        />
      ))}
    </>
  ) : (
    <p className="text-muted-foreground text-sm">尚未配置服务，默认不建立连接。</p>
  )
