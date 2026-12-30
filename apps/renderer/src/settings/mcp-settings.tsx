/** Local settings panel directly managing MCP servers with a modal add/edit dialog. */

import type { LocalScopeInput } from '@workspace/shared/shell'
import type { ReactElement } from 'react'
import { McpServerDialog } from './mcp-settings-dialog.tsx'
import { McpHomeView } from './mcp-settings-home.tsx'
import { useMcpSettingsController } from './mcp-settings-state.ts'

/** Configuration is edited locally; only confirmed main-process state drives connection diagnostics. */
export const McpSettingsPanel = ({ scopeId, generation }: LocalScopeInput): ReactElement => {
  const controller = useMcpSettingsController({ scopeId, generation })
  const { saved, readError, loading, editor, openAdd, openEdit, toggle } = controller
  return (
    <div className="settings-column">
      <McpHomeView
        servers={saved?.servers ?? []}
        connections={saved?.connections ?? []}
        readError={readError}
        loading={loading}
        busy={controller.busy || controller.oauthBusy}
        onAdd={openAdd}
        onEdit={openEdit}
        onToggle={toggle}
      />
      {editor.open ? <McpServerDialog controller={controller} /> : null}
    </div>
  )
}
