/** Local settings panel for installing, inspecting and managing external plugins. */

import type { ReactElement } from 'react'
import { useState } from 'react'
import { PluginManagerDetail } from './plugin-manager-detail.tsx'
import { PluginManagerHome } from './plugin-manager-home.tsx'
import { usePluginManagerController, pluginRestartRequired } from './plugin-manager-state.ts'

/** Coordinate plugin source drafts, catalog refresh and operation feedback. */
export const PluginManagerPanel = (): ReactElement => {
  const { snapshot, catalog, actions, logsOpen, setLogsOpen } = usePluginManagerController()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = selectedId ? catalog.view?.plugins.find((record) => record.manifest.id === selectedId) : undefined
  if (selected && catalog.view) {
    const active = catalog.view.active.find((row) => row.id === selected.manifest.id)
    return (
      <PluginManagerDetail
        record={selected}
        view={catalog.view}
        active={active}
        restartRequired={pluginRestartRequired(catalog.view, selected, active)}
        disabled={actions.disabled}
        logsOpen={logsOpen}
        setLogsOpen={setLogsOpen}
        onAction={actions.run}
        onUpdate={actions.update}
        onRetry={actions.retry}
        onBack={(): void => setSelectedId(null)}
        onRemoved={(): void => setSelectedId(null)}
      />
    )
  }
  return <PluginManagerHome snapshot={snapshot} catalog={catalog} actions={actions} logsOpen={logsOpen} setLogsOpen={setLogsOpen} onOpen={(record): void => setSelectedId(record.manifest.id)} />
}
