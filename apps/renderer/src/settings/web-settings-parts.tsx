/**
 * Module: renderer/settings/web-settings-parts
 * Responsibility: web search headings, actions and save feedback.
 * Boundary: controlled presentational parts; draft ownership and saving stay in the controller hook.
 */
import type { ReactElement } from 'react'
import type { WebSettings } from '@workspace/shared/capabilities'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Button } from '@workspace/ui/components/button'
import { DraftConflict } from '../app/draft-conflict.tsx'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import type { WebSettingsController } from './web-settings-state.ts'
export { WebServiceField } from './web-settings-provider-fields.tsx'
export { WebConnectionFields } from './web-settings-connection-fields.tsx'

/** Save/revoke action cluster; credential revocation sits beside save. */
export const WebSettingsActions = ({
  busy,
  saved,
  conflict,
  dirty,
  onClearKey,
}: {
  busy: boolean
  saved: WebSettings | null
  conflict: boolean
  dirty: boolean
  onClearKey: () => void
}): ReactElement => (
  <div className="settings-form-actions is-end">
    {saved?.hasKey ? (
      <Button type="button" variant="ghost" className="settings-danger-link" disabled={busy || conflict} onClick={onClearKey}>
        撤销搜索凭据…
      </Button>
    ) : null}
    <Button type="submit" disabled={busy || !saved || conflict || !dirty}>
      {busy ? '正在保存…' : '保存'}
    </Button>
  </div>
)

/** Draft conflict and read failures placed above the form they block. */
export const WebSettingsProblems = ({ controller }: { controller: WebSettingsController }): ReactElement => {
  const { draft, saved, conflict, busy, reading } = controller
  const savedRevision = saved?.revision
  return (
    <>
      {conflict ? (
        <div className="settings-notice">
          <DraftConflict
            disabled={busy}
            reload={() => draft.reset()}
            rebase={() => {
              if (savedRevision !== undefined) draft.change({ revision: savedRevision })
            }}
          />
        </div>
      ) : null}
      {reading.isError ? (
        <Alert variant="destructive" className="settings-notice">
          <AlertDescription>
            网页检索配置读取失败：{ipcErrorMessage(reading.error, '请检查本机存储后重试。')}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={reading.isFetching || busy}
              onClick={() => {
                void reading.refetch()
              }}
            >
              重新读取
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  )
}
