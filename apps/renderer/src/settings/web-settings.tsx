import type { LocalScopeInput } from '@workspace/shared/shell'
import type { ReactElement } from 'react'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { useWebSettingsController } from './web-settings-state.ts'
import { WebConnectionFields, WebServiceField, WebSettingsActions, WebSettingsProblems } from './web-settings-parts.tsx'
import { SettingsPageHeader } from './settings-page-header.tsx'

/** Web search settings panel keyed by the active local profile scope. */
export const WebSettingsPanel = (scope: LocalScopeInput): ReactElement => <WebSettingsForm key={JSON.stringify([scope.scopeId, scope.generation])} {...scope} />

const WebReasonNotice = ({ reason }: { reason: string | null | undefined }): ReactElement | null =>
  reason ? (
    <p role="status" className="settings-status-line">
      {reason}
    </p>
  ) : null

const WebSettingsForm = ({ scopeId, generation }: LocalScopeInput): ReactElement => {
  const controller = useWebSettingsController({ scopeId, generation })
  const { config, key, saved, busy, conflict, dirty, reading, setConfig, setKind, setKey, save } = controller
  return (
    <div className="settings-column">
      <section aria-label="网页检索设置" className="settings-view">
        <SettingsPageHeader title="网页检索" />
        <WebReasonNotice reason={saved?.reason} />
        <WebSettingsProblems controller={controller} />
        {saved ? (
          <form
            className="web-settings-form"
            onSubmit={(event): void => {
              event.preventDefault()
              void save()
            }}
          >
            <div className="settings-fields">
              <WebServiceField config={config} saved={saved} busy={busy} setKind={setKind} />
              <WebConnectionFields config={config} apiKey={key} saved={saved} busy={busy} setConfig={setConfig} setKey={setKey} />
            </div>
            <WebSettingsActions busy={busy} saved={saved} conflict={conflict} dirty={dirty} onClearKey={(): void => void save(true)} />
          </form>
        ) : reading.isError ? null : (
          <div role="status" aria-label="正在读取搜索配置…" aria-busy="true" className="settings-fields">
            <div className="settings-item-row settings-row-skeleton" aria-hidden="true">
              <Skeleton className="h-4 w-20" />
              <Skeleton className="settings-skeleton-control" />
            </div>
            <div className="flex flex-col gap-2" aria-hidden="true">
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-9 w-full rounded-md" />
            </div>
            <div className="flex flex-col gap-2" aria-hidden="true">
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-9 w-full rounded-md" />
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
