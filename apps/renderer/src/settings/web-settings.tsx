import type { LocalScopeInput } from '@workspace/shared/shell'
import { FieldGroup } from '@workspace/ui/components/field'
import type { ReactElement } from 'react'
import { useWebSettingsController } from './web-settings-state.ts'
import { WebConnectionFields, WebSearchFields, WebSettingsActions, WebSettingsFeedback, WebSettingsHeader } from './web-settings-parts.tsx'

/** Web search settings panel keyed by the active local profile scope. */
export const WebSettingsPanel = (scope: LocalScopeInput): ReactElement => <WebSettingsForm key={JSON.stringify([scope.scopeId, scope.generation])} {...scope} />

const WebSettingsForm = ({ scopeId, generation }: LocalScopeInput): ReactElement => {
  const controller = useWebSettingsController({ scopeId, generation })
  const { saved, config, key, memory, conflict, busy, setConfig, setKey, setMemory, save } = controller
  return (
    <section aria-label="网页检索设置" className="settings-section">
      <WebSettingsHeader saved={saved} />
      <form
        onSubmit={(event): void => {
          event.preventDefault()
          void save()
        }}
      >
        <FieldGroup>
          <WebConnectionFields config={config} key={key} memory={memory} saved={saved} busy={busy} setConfig={setConfig} setKey={setKey} setMemory={setMemory} />
          <WebSearchFields config={config} saved={saved} busy={busy} setConfig={setConfig} />
          <WebSettingsActions
            busy={busy}
            saved={saved}
            conflict={conflict}
            onClearKey={(): void => {
              void save(true)
            }}
          />
        </FieldGroup>
      </form>
      <WebSettingsFeedback controller={controller} />
    </section>
  )
}
