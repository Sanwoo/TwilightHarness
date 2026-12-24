import { useState, type ReactElement } from 'react'
import { PluginResource } from './plugin-runtime.tsx'
import { useLocalView } from '../app/local-state.ts'
import { desktopClient } from '../app/clients/plugins.ts'
import { SettingsStatusLine, SettingsTextButton } from '../settings/settings-feedback.tsx'

/** On-demand read of one active plugin slot resource. */
export const ResourcePreview = ({ pluginId, id }: { pluginId: string; id: string }): ReactElement => {
  const scope = useLocalView((state) => state.snapshot)
  const [value, setValue] = useState<unknown>(undefined)
  const [error, setError] = useState('')
  return (
    <div>
      <SettingsTextButton
        disabled={!scope}
        onClick={() => {
          setError('')
          if (scope)
            void desktopClient
              .readPluginSlot({ scopeId: scope.scopeId, generation: scope.generation, pluginId, slot: 'resources', id })
              .then((value): void => {
                setValue(value)
                setError('')
              })
              .catch((error: unknown) => setError(String(error)))
        }}
      >
        查看资源 {id}
      </SettingsTextButton>
      {value !== undefined ? (
        <div className="mt-3">
          <PluginResource pluginId={pluginId} id={id} value={value} />
        </div>
      ) : null}
      {error ? <SettingsStatusLine error>{error}</SettingsStatusLine> : null}
    </div>
  )
}
