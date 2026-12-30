/** Modal add/edit dialog for a manual MCP server with status, resources and deletion. */

import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@workspace/ui/components/dialog'
import { FieldLegend, FieldSet } from '@workspace/ui/components/field'
import { useState, type FormEvent, type ReactElement } from 'react'
import { ConfirmAction } from '../app/confirm-action.tsx'
import { DraftConflict } from '../app/draft-conflict.tsx'
import { useDialogReturnFocus } from '../hooks/use-dialog-return-focus.ts'
import { McpResourcePanel } from './mcp-resource-panel.tsx'
import { McpConnectionSection } from './mcp-server-list.tsx'
import { McpSettingsFields } from './mcp-settings-form.tsx'
import type { McpSettingsController } from './mcp-settings-state.ts'
import { SettingsStatusLine, SettingsQuietButton } from './settings-feedback.tsx'

/** Modal editor preserving confirmed save state, conflict recovery and pending focus behavior. */
export const McpServerDialog = ({ controller }: { controller: McpSettingsController }): ReactElement => {
  const { editor, saved, savedServer, connection, busy, oauthBusy, readError, conflict, resource } = controller
  const { cancelDialog, reloadDraft, rebaseDraft, submit, remove, reconnect, setUri } = controller
  const [removing, setRemoving] = useState(false)
  const [invalidError, setInvalidError] = useState('')
  const locked = busy || oauthBusy || !saved
  const message = invalidError
  const focus = useDialogReturnFocus()
  const onInvalidCapture = (event: FormEvent<HTMLFormElement>): void => {
    if (!(event.target instanceof HTMLElement)) return
    const target = event.target
    target.setAttribute('aria-invalid', 'true')
    target.closest('[data-slot="field"]')?.setAttribute('data-invalid', 'true')
    for (let ancestor = target.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const trigger = ancestor.querySelector<HTMLElement>(':scope > [data-slot="collapsible-trigger"]')
      if (trigger?.getAttribute('data-state') === 'closed') trigger.click()
    }
    queueMicrotask((): void => target.focus())
    const label =
      target.getAttribute('aria-label') ??
      (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement ? target.labels?.[0]?.textContent : undefined) ??
      '配置字段'
    setInvalidError(`${label}：${target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement ? target.validationMessage : '输入无效'}`)
  }
  return (
    <Dialog
      open={editor.open}
      onOpenChange={(open): void => {
        if (!open && !locked) {
          setRemoving(false)
          cancelDialog()
        }
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl" showCloseButton={!locked} {...focus}>
        <DialogHeader>
          <DialogTitle>{editor.editing ? `编辑 ${editor.editing}` : '添加 MCP 服务'}</DialogTitle>
          <DialogDescription className="sr-only">配置 MCP 服务连接与认证</DialogDescription>
        </DialogHeader>
        {readError ? <SettingsStatusLine error>{readError}</SettingsStatusLine> : null}
        {savedServer ? (
          <McpConnectionSection
            server={savedServer}
            state={connection}
            busy={locked}
            onReconnect={(server): void => {
              void reconnect(server)
            }}
          />
        ) : null}
        <form
          aria-label="MCP 服务配置"
          onInvalidCapture={onInvalidCapture}
          onChange={(event): void => {
            if (event.target instanceof HTMLElement) {
              event.target.removeAttribute('aria-invalid')
              event.target.closest('[data-slot="field"]')?.removeAttribute('data-invalid')
            }
            if (invalidError) setInvalidError('')
          }}
          onSubmit={(event): void => {
            event.preventDefault()
            void submit()
          }}
        >
          <FieldSet disabled={locked}>
            <FieldLegend className="sr-only">MCP 服务</FieldLegend>
            <McpSettingsFields controller={controller} disabled={locked} />
            {conflict ? (
              <div className="settings-notice">
                <DraftConflict disabled={locked} reload={reloadDraft} rebase={rebaseDraft} />
              </div>
            ) : null}
            {message ? <SettingsStatusLine error>{message}</SettingsStatusLine> : null}
            <div className="settings-form-actions is-end">
              <SettingsQuietButton disabled={locked} onClick={cancelDialog}>
                取消
              </SettingsQuietButton>
              <Button type="submit" disabled={locked || conflict}>
                {busy ? '正在保存并关闭旧连接…' : '保存服务'}
              </Button>
            </div>
          </FieldSet>
        </form>
        {savedServer ? (
          <>
            <McpResourcePanel
              reading={resource.reading}
              uri={editor.uri}
              disabled={locked}
              {...(resource.resource.key === resource.readKey && resource.resource.value ? { result: resource.resource.value } : {})}
              {...(resource.resourceError.key === resource.readKey && resource.resourceError.message ? { error: resource.resourceError.message } : {})}
              onUriChange={setUri}
              onRead={(method): void => {
                void resource.read(method)
              }}
              onCancel={resource.cancelActive}
            />
            <div className="settings-danger-zone">
              <Button type="button" variant="ghost" className="settings-danger-link" disabled={locked} onClick={() => setRemoving(true)}>
                移除服务…
              </Button>
              {removing ? (
                <ConfirmAction
                  title={`移除 MCP 服务“${savedServer.serverName}”？`}
                  confirm="移除服务"
                  onCancel={() => setRemoving(false)}
                  onConfirm={() => {
                    setRemoving(false)
                    void remove(savedServer)
                  }}
                />
              ) : null}
            </div>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
