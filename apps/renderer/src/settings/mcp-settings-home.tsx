/** Server inventory view for the MCP settings panel. */

import type { McpServer, McpSettings } from '@workspace/shared/capabilities'
import { Plus } from 'lucide-react'
import type { ReactElement } from 'react'
import { McpServerList } from './mcp-server-list.tsx'
import { SettingsLoadingSkeleton, SettingsStatusLine, SettingsTextButton } from './settings-feedback.tsx'

interface McpHomeViewProps {
  servers: McpServer[]
  connections: McpSettings['connections']
  readError: string
  notice: string
  error: string
  loading: boolean
  onAdd: () => void
  onOpen: (server: McpServer) => void
}

/** Saved MCP services and the single add-service entry point. */
export const McpHomeView = ({ servers, connections, readError, notice, error, loading, onAdd, onOpen }: McpHomeViewProps): ReactElement => (
  <div className="settings-column">
    <section aria-label="MCP 服务设置" className="settings-view">
      <section aria-label="MCP 服务" className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">MCP 服务</h2>
          <SettingsTextButton onClick={onAdd}>
            <Plus aria-hidden="true" />
            添加服务
          </SettingsTextButton>
        </div>
        {readError ? <SettingsStatusLine error>{readError}</SettingsStatusLine> : null}
        {loading ? <SettingsLoadingSkeleton label="正在读取 MCP 设置…" rows={2} /> : <McpServerList servers={servers} connections={connections} onOpen={onOpen} />}
        {notice ? <SettingsStatusLine>{notice}</SettingsStatusLine> : null}
        {error ? <SettingsStatusLine error>{error}</SettingsStatusLine> : null}
      </section>
    </section>
  </div>
)
