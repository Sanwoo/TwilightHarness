/** Single MCP service detail view with connection form, tools, resources and removal. */

import type { McpServer } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { ChevronLeft } from 'lucide-react'
import { useState, type ReactElement } from 'react'
import { ConfirmAction } from '../app/confirm-action.tsx'
import { mcpServerStatus } from './mcp-connection-status.ts'
import { McpResourcePanel } from './mcp-resource-panel.tsx'
import { McpConnectionSection } from './mcp-server-list.tsx'
import { McpSettingsForm } from './mcp-settings-form.tsx'
import { useMcpSettingsController } from './mcp-settings-state.ts'

type McpSettingsController = ReturnType<typeof useMcpSettingsController>

const McpDangerZone = ({ server, busy, onRemove }: { server: McpServer; busy: boolean; onRemove: () => void }): ReactElement => {
  const [removing, setRemoving] = useState(false)
  return (
    <div className="settings-danger-zone">
      <Button type="button" variant="ghost" className="settings-danger-link" disabled={busy} onClick={(): void => setRemoving(true)}>
        移除服务…
      </Button>
      {removing ? (
        <ConfirmAction
          title={`移除 MCP 服务“${server.serverName}”？`}
          confirm="移除服务"
          onCancel={(): void => setRemoving(false)}
          onConfirm={(): void => {
            setRemoving(false)
            onRemove()
          }}
        />
      ) : null}
    </div>
  )
}

const McpDetailMessages = ({ notice, error }: { notice: string; error: string }): ReactElement => (
  <>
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
  </>
)

const McpDetailHeading = ({ title, subtitle, readError, onBack }: { title: string; subtitle: string; readError: string; onBack: () => void }): ReactElement => (
  <>
    <button type="button" className="settings-back" onClick={onBack}>
      <ChevronLeft aria-hidden="true" />
      <span>MCP 服务</span>
    </button>
    <header className="settings-view-head">
      <h2 className="settings-page-title">{title}</h2>
      <p className="settings-page-subtitle">{subtitle}</p>
    </header>
    {readError ? (
      <p role="alert" className="settings-status-line is-error">
        {readError}
      </p>
    ) : null}
  </>
)

const McpDetailExtras = ({ controller, savedServer, editing }: { controller: McpSettingsController; savedServer: McpServer | undefined; editing: string | null }): ReactElement => {
  const { busy, saved, readKey, resource, resourceError, reading, uri, reconnect, setUri, read, cancelActive } = controller
  const connection = saved?.connections.find((row) => row.serverName === editing)
  return (
    <>
      {savedServer ? (
        <McpConnectionSection
          server={savedServer}
          state={connection}
          busy={busy}
          onReconnect={(server): void => {
            reconnect(server)
          }}
        />
      ) : null}
      {editing ? (
        <McpResourcePanel
          editing={editing}
          reading={reading}
          uri={uri}
          {...(resource.key === readKey && resource.value ? { result: resource.value } : {})}
          {...(resourceError.key === readKey && resourceError.message ? { error: resourceError.message } : {})}
          onUriChange={setUri}
          onRead={(method): void => {
            void read(method)
          }}
          onCancel={cancelActive}
        />
      ) : null}
    </>
  )
}

const McpDetailForm = ({
  controller,
  savedServer,
  onCancel,
  onSubmitted,
}: {
  controller: McpSettingsController
  savedServer: McpServer | undefined
  onCancel: () => void
  onSubmitted: () => void
}): ReactElement => {
  const { busy, conflict, saved, editing, config, args, bindings, secretRef, secret, memory, setConfig, setArgs, setBindings, setSecretRef, setSecret, setMemory, submit, revoke, draft } = controller
  const savedRevision = saved?.revision
  return (
    <McpSettingsForm
      state={{ editing, busy, conflict, saved, config, args, bindings, secretRef, secret, memory }}
      actions={{
        setConfig,
        setArgs,
        setBindings,
        setSecretRef,
        setSecret,
        setMemory,
        onSubmit: (): void => {
          void submit().then((ok): void => {
            if (ok) onSubmitted()
          })
        },
        onRevoke: revoke,
        onCancel,
        onReloadDraft: (): void => draft.reset(),
        onRebaseDraft: (): void => {
          if (savedRevision !== undefined) draft.change({ revision: savedRevision })
        },
      }}
    >
      <McpDetailExtras controller={controller} savedServer={savedServer} editing={editing} />
    </McpSettingsForm>
  )
}

/** Edit one selected server while confirming saves against the latest main-owned revision. */
export const McpDetailView = ({
  controller,
  onBack,
  onCancel,
  onRemoved,
  onSubmitted,
}: {
  controller: McpSettingsController
  onBack: () => void
  onCancel: () => void
  onRemoved: () => void
  onSubmitted: () => void
}): ReactElement => {
  const { busy, error, notice, readError, saved, editing, config, remove } = controller
  const savedServer = editing ? saved?.servers.find((server) => server.serverName === editing) : undefined
  const connection = saved?.connections.find((row) => row.serverName === editing)
  const title = savedServer?.serverName ?? (config.serverName.trim() || '新增服务')
  const subtitle = `${config.transport === 'stdio' ? 'stdio' : 'Streamable HTTP'} · ${savedServer ? mcpServerStatus(savedServer, connection) : '尚未保存'}`
  return (
    <div className="settings-column">
      <section aria-label={`MCP 服务 ${title}`} className="settings-view">
        <McpDetailHeading title={title} subtitle={subtitle} readError={readError} onBack={onBack} />
        <McpDetailForm controller={controller} savedServer={savedServer} onCancel={onCancel} onSubmitted={onSubmitted} />
        <McpDetailMessages notice={notice} error={error} />
        {savedServer ? (
          <McpDangerZone
            server={savedServer}
            busy={busy}
            onRemove={(): void => {
              remove(savedServer)
              onRemoved()
            }}
          />
        ) : null}
      </section>
    </div>
  )
}
