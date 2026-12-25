import type { LocalScopeInput } from '@workspace/shared/shell'
import type { ReactElement } from 'react'
import { useState } from 'react'
import { webSearchModeSummary, webServiceSubtitle, webServiceTitle } from './web-service-catalog.ts'
import { useWebSettingsController } from './web-settings-state.ts'
import { WebAdvancedFields, WebConnectionFields, WebFreeSearchNote, WebSearchServiceList, WebSettingsActions, WebSettingsFeedback, WebSettingsProblems } from './web-settings-parts.tsx'
import { SettingsDetailBreadcrumb } from './settings-detail-breadcrumb.tsx'

type WebSettingsController = ReturnType<typeof useWebSettingsController>

/** Web search settings panel keyed by the active local profile scope. */
export const WebSettingsPanel = (scope: LocalScopeInput): ReactElement => <WebSettingsForm key={JSON.stringify([scope.scopeId, scope.generation])} {...scope} />

const WebReasonNotice = ({ reason }: { reason: string | null | undefined }): ReactElement | null =>
  reason ? (
    <p role="status" className="settings-status-line">
      {reason}
    </p>
  ) : null

const WebServiceChooser = ({ controller, onOpen }: { controller: WebSettingsController; onOpen: () => void }): ReactElement => {
  const { saved, busy, setKind } = controller
  return (
    <section aria-label="网页检索设置" className="settings-view">
      <header className="settings-view-head is-top">
        <h2 className="settings-page-title">网页检索</h2>
        <p className="settings-page-subtitle">{webSearchModeSummary(saved)}</p>
        <WebReasonNotice reason={saved?.reason} />
      </header>
      <WebSettingsProblems controller={controller} />
      <section aria-label="搜索服务" className="settings-section">
        <h3 className="settings-section-title">搜索服务</h3>
        <WebSearchServiceList
          saved={saved}
          busy={busy}
          onOpen={(kind): void => {
            setKind(kind)
            onOpen()
          }}
        />
      </section>
      <WebSettingsFeedback controller={controller} />
    </section>
  )
}

const WebFormFields = ({
  config,
  apiKey,
  memory,
  saved,
  busy,
  conflict,
  setConfig,
  setKey,
  setMemory,
  save,
}: Pick<WebSettingsController, 'config' | 'memory' | 'saved' | 'busy' | 'conflict' | 'setConfig' | 'setKey' | 'setMemory' | 'save'> & { apiKey: string }): ReactElement => {
  const canSaveKeyless = config.kind === 'keyless' && saved !== null && saved.config.kind !== 'keyless'
  return (
    <>
      {config.kind === 'keyless' ? (
        <WebFreeSearchNote />
      ) : (
        <>
          <section aria-label="连接" className="settings-section">
            <h3 className="settings-section-title">连接</h3>
            <div className="settings-fields">
              <WebConnectionFields config={config} apiKey={apiKey} memory={memory} saved={saved} busy={busy} setConfig={setConfig} setKey={setKey} setMemory={setMemory} />
            </div>
          </section>
          <WebAdvancedFields config={config} saved={saved} busy={busy} setConfig={setConfig} />
        </>
      )}
      {config.kind === 'keyless' ? (
        canSaveKeyless ? (
          <WebSettingsActions busy={busy} saved={saved} conflict={conflict} onClearKey={(): void => void save(true)} showDanger={false} />
        ) : null
      ) : (
        <WebSettingsActions busy={busy} saved={saved} conflict={conflict} onClearKey={(): void => void save(true)} />
      )}
    </>
  )
}

const WebServiceDetail = ({ controller, onBack }: { controller: WebSettingsController; onBack: () => void }): ReactElement => {
  const { config, key, memory, saved, busy, conflict, setConfig, setKey, setMemory, save } = controller
  const title = webServiceTitle(config.kind)
  return (
    <section aria-label="网页检索设置" className="settings-view">
      <SettingsDetailBreadcrumb items={[{ label: '本机设置' }, { label: '网页检索', onClick: onBack }, { label: title }]} />
      <header className="settings-view-head">
        <h2 className="settings-page-title">{title}</h2>
        <p className="settings-page-subtitle">{webServiceSubtitle(config.kind)}</p>
        <WebReasonNotice reason={saved?.reason} />
      </header>
      <WebSettingsProblems controller={controller} />
      <form
        onSubmit={(event): void => {
          event.preventDefault()
          void save()
        }}
      >
        <WebFormFields config={config} apiKey={key} memory={memory} saved={saved} busy={busy} conflict={conflict} setConfig={setConfig} setKey={setKey} setMemory={setMemory} save={save} />
      </form>
      <WebSettingsFeedback controller={controller} />
    </section>
  )
}

const WebSettingsForm = ({ scopeId, generation }: LocalScopeInput): ReactElement => {
  const controller = useWebSettingsController({ scopeId, generation })
  const [view, setView] = useState<'chooser' | 'detail'>('chooser')
  return (
    <div className="settings-column">
      {view === 'chooser' ? <WebServiceChooser controller={controller} onOpen={(): void => setView('detail')} /> : <WebServiceDetail controller={controller} onBack={(): void => setView('chooser')} />}
    </div>
  )
}
