/** Server inventory view for the MCP settings panel. */

import type { McpServer, McpSettings } from '@workspace/shared/capabilities'
import { Plus } from 'lucide-react'
import type { ReactElement } from 'react'
import { McpServerList } from './mcp-server-list.tsx'
import { SettingsRowSkeleton, SettingsStatusLine, SettingsTextButton } from './settings-feedback.tsx'
import { SettingsPageHeader } from './settings-page-header.tsx'

interface McpHomeViewProps {
  servers: McpServer[]
  connections: McpSettings['connections']
  readError: string
  loading: boolean
  busy: boolean
  onAdd: () => void
  onEdit: (server: McpServer) => void
  onToggle: (server: McpServer) => void
}

/** Saved MCP services and the single add-service entry point. */
export const McpHomeView = ({ servers, connections, readError, loading, busy, onAdd, onEdit, onToggle }: McpHomeViewProps): ReactElement => (
  <div className="settings-column">
    <section aria-label="MCP 服务设置" className="settings-view">
      <SettingsPageHeader
        title="MCP 服务"
        action={
          <SettingsTextButton disabled={loading || busy} onClick={onAdd}>
            <Plus aria-hidden="true" />
            添加服务
          </SettingsTextButton>
        }
      />
      <section aria-label="MCP 服务列表" className="settings-section">
        {readError ? <SettingsStatusLine error>{readError}</SettingsStatusLine> : null}
        {loading ? (
          <SettingsRowSkeleton label="正在读取 MCP 设置…" rows={2} variant="list-switch" />
        ) : (
          <McpServerList servers={servers} connections={connections} busy={busy} onEdit={onEdit} onToggle={onToggle} />
        )}
      </section>
    </section>
  </div>
)
