/** Local settings panel for editing MCP server configuration, connections and resources. */

import type { LocalScopeInput } from '@workspace/shared/shell'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Button } from '@workspace/ui/components/button'
import type { ReactElement } from 'react'
import { DraftConflict } from '../app/draft-conflict.tsx'
import { McpResourcePanel } from './mcp-resource-panel.tsx'
import { McpServerList } from './mcp-server-list.tsx'
import { McpSettingsForm } from './mcp-settings-form.tsx'
import { useMcpSettingsController } from './mcp-settings-state.ts'

/** Configuration is edited locally; only confirmed main-process state drives connection diagnostics. */
export const McpSettingsPanel = ({ scopeId, generation }: LocalScopeInput): ReactElement => {
  const controller = useMcpSettingsController({ scopeId, generation })
  const { busy, error, notice, readError, saved, draft, editing, conflict, config, args, bindings, secretRef, secret, memory, uri } = controller
  const { setConfig, setArgs, setBindings, setSecretRef, setSecret, setMemory, setUri, submit, edit, toggle, reconnect, remove, revoke } = controller
  const { resource, resourceError, reading, read, cancelActive, readKey } = controller
  return (
    <section aria-label="MCP 服务设置" className="settings-section">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-medium">MCP 服务</h2>
        <Button variant="outline" onClick={() => edit()}>
          新增服务
        </Button>
      </div>
      <p className="text-muted-foreground text-sm">仅连接你信任的服务。stdio 进程以本机应用权限运行；外部调用沿用会话的操作审批。</p>
      <McpServerList servers={saved?.servers ?? []} connections={saved?.connections ?? []} busy={busy} onEdit={(server) => edit(server)} onToggle={toggle} onReconnect={reconnect} onRemove={remove} />
      {conflict ? <DraftConflict disabled={busy} reload={() => draft.reset()} rebase={() => draft.change({ revision: saved!.revision })} /> : null}
      <McpSettingsForm
        state={{ editing, busy, conflict, saved, config, args, bindings, secretRef, secret, memory }}
        actions={{ setConfig, setArgs, setBindings, setSecretRef, setSecret, setMemory, onSubmit: () => void submit(), onRevoke: revoke }}
      />
      {editing ? (
        <McpResourcePanel
          editing={editing}
          reading={reading}
          uri={uri}
          {...(resource.key === readKey && resource.value ? { result: resource.value } : {})}
          {...(resourceError.key === readKey && resourceError.message ? { error: resourceError.message } : {})}
          onUriChange={setUri}
          onRead={(method) => {
            void read(method)
          }}
          onCancel={cancelActive}
        />
      ) : null}
      {notice ? (
        <p role="status" className="text-sm">
          {notice}
        </p>
      ) : null}
      {readError ? (
        <Alert variant="destructive">
          <AlertDescription>{readError}</AlertDescription>
        </Alert>
      ) : null}
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </section>
  )
}
