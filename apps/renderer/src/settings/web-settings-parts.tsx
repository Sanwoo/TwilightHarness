/**
 * Module: renderer/settings/web-settings-parts
 * Responsibility: web search headings, free-search note, actions and save feedback.
 * Boundary: controlled presentational parts; draft ownership and saving stay in the controller hook.
 */
import type { ReactElement } from 'react'
import type { WebSettings } from '@workspace/shared/capabilities'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Button } from '@workspace/ui/components/button'
import { DraftConflict } from '../app/draft-conflict.tsx'
import type { WebSettingsController } from './web-settings-state.ts'
import { SettingsStatusLine } from './settings-feedback.tsx'
export { WebAdvancedFields, WebSearchServiceList } from './web-settings-provider-fields.tsx'
export { WebConnectionFields } from './web-settings-connection-fields.tsx'

/** Keyless provider description; free search needs no connection configuration. */
export const WebFreeSearchNote = (): ReactElement => (
  <section aria-label="免费搜索" className="settings-section">
    <h3 className="settings-section-title">无需配置</h3>
    <p className="settings-status-line">
      当前使用 OpenCode keyless 免费搜索 provider：Exa、TinyFish、Tavily、Parallel、Firecrawl。无需端点或 API Key。免费额度由第三方搜索服务提供，可能限流或暂时不可用；选择自备搜索服务后可提高稳定性。
    </p>
  </section>
)

/** Save action and collapsed credential revocation with confirmation. */
export const WebSettingsActions = ({
  busy,
  saved,
  conflict,
  onClearKey,
  showDanger = true,
}: {
  busy: boolean
  saved: WebSettings | null
  conflict: boolean
  onClearKey: () => void
  showDanger?: boolean
}): ReactElement => (
  <>
    <div className="settings-form-actions">
      <Button type="submit" disabled={busy || !saved || conflict}>
        {busy ? '正在保存…' : '保存搜索配置'}
      </Button>
    </div>
    {showDanger ? (
      <div className="settings-danger-zone">
        <Button type="button" variant="ghost" className="settings-danger-link" disabled={busy || !saved?.hasKey} onClick={onClearKey}>
          撤销搜索凭据…
        </Button>
      </div>
    ) : null}
  </>
)

/** Draft conflict and read failures placed above the form they block. */
export const WebSettingsProblems = ({ controller }: { controller: WebSettingsController }): ReactElement => {
  const { draft, saved, conflict, busy, error, reading } = controller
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
      {error || reading.isError ? (
        <Alert variant="destructive" className="settings-notice">
          <AlertDescription>
            {error || '网页检索配置读取失败。'}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={reading.isFetching || busy}
              onClick={() => {
                void reading.refetch()
              }}
            >
              {reading.isFetching ? '正在读取…' : '重新读取'}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  )
}

/** Save confirmation placed near the form actions. */
export const WebSettingsFeedback = ({ controller }: { controller: WebSettingsController }): ReactElement => {
  const { message } = controller
  return <>{message ? <SettingsStatusLine>{message}</SettingsStatusLine> : null}</>
}
