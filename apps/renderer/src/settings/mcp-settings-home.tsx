/** Server inventory view for the MCP settings panel. */

import type { McpServer, McpSettings } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Plus } from 'lucide-react'
import type { ReactElement } from 'react'
import { McpServerList } from './mcp-server-list.tsx'

interface McpHomeViewProps {
  servers: McpServer[]
  connections: McpSettings['connections']
  readError: string
  notice: string
  error: string
  onAdd: () => void
  onOpen: (server: McpServer) => void
}

/** Saved MCP services and the single add-service entry point. */
export const McpHomeView = ({ servers, connections, readError, notice, error, onAdd, onOpen }: McpHomeViewProps): ReactElement => (
  <div className="settings-column">
    <section aria-label="MCP 服务设置" className="settings-view">
      <section aria-label="MCP 服务" className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">MCP 服务</h2>
          <Button type="button" variant="ghost" size="sm" className="settings-text-action" onClick={onAdd}>
            <Plus aria-hidden="true" />
            添加服务
          </Button>
        </div>
        {readError ? (
          <p role="alert" className="settings-status-line is-error">
            {readError}
          </p>
        ) : null}
        <McpServerList servers={servers} connections={connections} onOpen={onOpen} />
        {notice ? (
          <p role="status" className="settings-status-line">
            {notice}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="settings-status-line is-error">
            {error}
          </p>
        ) : null}
      </section>
    </section>
  </div>
)
