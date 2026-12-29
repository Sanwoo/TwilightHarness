/** Local settings panel for editing MCP server configuration, connections and resources. */

import type { McpServer } from '@workspace/shared/capabilities'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { useState, type ReactElement } from 'react'
import { McpChooseView } from './mcp-settings-choose.tsx'
import { McpDetailView } from './mcp-settings-detail.tsx'
import { McpHomeView } from './mcp-settings-home.tsx'
import { useMcpSettingsController } from './mcp-settings-state.ts'

type McpView = 'home' | 'choose' | 'detail'

/** Configuration is edited locally; only confirmed main-process state drives connection diagnostics. */
export const McpSettingsPanel = ({ scopeId, generation }: LocalScopeInput): ReactElement => {
  const controller = useMcpSettingsController({ scopeId, generation })
  const { error, notice, readError, loading, saved, config, setConfig, setBindings, edit } = controller
  const [view, setView] = useState<McpView>('home')
  const goHome = (): void => {
    edit()
    setView('home')
  }
  const discardDraft = (): void => {
    controller.draft.reset()
    goHome()
  }
  if (view === 'choose') {
    const chooseTransport = (transport: McpServer['transport']): void => {
      setConfig(
        transport === 'stdio'
          ? { serverName: config.serverName, enabled: config.enabled, transport: 'stdio', command: '', args: [], env: {} }
          : { serverName: config.serverName, enabled: config.enabled, transport: 'streamable-http', url: '', headers: {} },
      )
      setBindings('{}')
      setView('detail')
    }
    return <McpChooseView onBack={goHome} onChoose={chooseTransport} />
  }
  if (view === 'detail') return <McpDetailView controller={controller} onBack={goHome} onCancel={discardDraft} onRemoved={goHome} onSubmitted={(): void => setView('home')} />
  return (
    <McpHomeView
      servers={saved?.servers ?? []}
      connections={saved?.connections ?? []}
      readError={readError}
      notice={notice}
      error={error}
      loading={loading}
      onAdd={(): void => {
        controller.draft.reset()
        edit()
        setView('choose')
      }}
      onOpen={(server): void => {
        edit(server)
        setView('detail')
      }}
    />
  )
}
