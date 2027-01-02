/** Local trigger interface settings, status and one-time token display. */
import { DEFAULT_AUTOMATION_API_PORT, type AutomationApiView, type LocalScopeInput } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import { FieldError } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { useEffect, useState, type ReactElement } from 'react'
import { toast } from 'sonner'
import { desktopClient } from '../app/clients/settings.ts'
import { settleAsync } from '../app/async-result.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { SettingsQuietButton, SettingsStatusLine, SettingsSwitchRow } from './settings-feedback.tsx'
import { PortCombobox } from './port-combobox.tsx'
import { validatePortInput } from './port-input.ts'

const AutomationApiSettingsForm = ({ scopeId, generation }: LocalScopeInput): ReactElement => {
  const [reloadVersion, setReloadVersion] = useState(0)
  const [view, setView] = useState<AutomationApiView | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [enabled, setEnabled] = useState(false)
  const [port, setPort] = useState(String(DEFAULT_AUTOMATION_API_PORT))
  const [busy, setBusy] = useState(false)
  const [token, setToken] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    toast.dismiss('automation-api-save')
    toast.dismiss('automation-api-copy')
    void desktopClient
      .getAutomationApi({ scopeId, generation })
      .then((loaded): void => {
        if (!active) return
        setView(loaded)
        setEnabled(loaded.enabled)
        setPort(String(loaded.port))
      })
      .catch((failure: unknown): void => {
        if (active) setLoadError(ipcErrorMessage(failure, '无法读取本机触发接口设置，请重试。'))
      })
      .finally((): void => {
        if (active) setLoading(false)
      })
    return (): void => {
      active = false
    }
  }, [scopeId, generation, reloadVersion])

  const reload = (): void => {
    setLoading(true)
    setLoadError('')
    setView(null)
    setEnabled(false)
    setPort(String(DEFAULT_AUTOMATION_API_PORT))
    setToken(null)
    setReloadVersion((saved) => saved + 1)
  }

  const portResult = validatePortInput(port)
  const portInvalid = !portResult.valid
  const portValue = portResult.valid ? portResult.value : null
  const controlsDisabled = loading || busy || !view
  const dirty = !!view && (enabled !== view.enabled || portValue !== view.port)
  const saveDisabled = controlsDisabled || portInvalid || !dirty
  const rotateAvailable = !!view && (view.enabled || view.tokenConfigured)
  const rotateDisabled = controlsDisabled || !rotateAvailable || portInvalid
  const endpoint = view?.running && view.boundPort !== null ? `http://127.0.0.1:${view.boundPort}` : null
  const statusText = !view?.enabled ? '已停用' : endpoint ? `运行中 · ${endpoint}` : '未运行'
  const tokenText = view?.tokenConfigured ? (view.tokenHint ? `已配置 · ${view.tokenHint}` : '已配置') : '未配置'

  const save = async (rotateToken = false): Promise<void> => {
    if (!view || busy || portValue === null) return
    setBusy(true)
    const outcome = await settleAsync(() =>
      desktopClient.saveAutomationApi({
        scopeId,
        generation,
        expectedRevision: view.revision,
        settings: { enabled, port: portValue },
        ...(rotateToken ? { rotateToken: true } : {}),
      }),
    )
    if (outcome.ok) {
      setView(outcome.value.view)
      setEnabled(outcome.value.view.enabled)
      setPort(String(outcome.value.view.port))
      setToken(outcome.value.token ?? null)
      toast.success(
        rotateToken
          ? outcome.value.view.enabled
            ? '令牌已轮换，旧令牌已失效。'
            : '令牌已轮换，本机触发接口已停用。旧令牌已失效。'
          : outcome.value.token
            ? '本机触发接口已启用并生成新令牌。'
            : outcome.value.view.enabled
              ? '本机触发接口设置已保存。'
              : '本机触发接口已停用并保存。',
        { id: 'automation-api-save' },
      )
    } else {
      toast.error(`本机触发接口设置未保存：${ipcErrorMessage(outcome.error, '请重试。')}`, { id: 'automation-api-save' })
    }
    setBusy(false)
  }

  const copyToken = async (): Promise<void> => {
    if (!token) return
    const outcome = await settleAsync(() => navigator.clipboard.writeText(token))
    if (outcome.ok) toast.success('已复制到剪贴板。', { id: 'automation-api-copy' })
    else toast.error('复制失败，请手动选择令牌并复制。', { id: 'automation-api-copy' })
  }

  return (
    <section aria-label="本机触发接口" className="settings-view" aria-busy={loading || busy}>
      {token ? (
        <section aria-label="一次性新令牌" className="settings-section">
          <div className="settings-item-row">
            <span className="settings-item-copy">
              <Input
                id="automation-api-token"
                className="font-mono"
                aria-label="新令牌"
                readOnly
                value={token}
                onFocus={(event): void => {
                  event.currentTarget.select()
                }}
              />
            </span>
            <Button type="button" variant="outline" onClick={(): void => void copyToken()}>
              复制
            </Button>
          </div>
          <p role="alert" className="settings-status-line">
            仅显示一次，请立即复制保存。
          </p>
        </section>
      ) : null}

      <section aria-label="本机触发接口设置" className="settings-section">
        {loading ? (
          <div role="status" aria-label="正在读取本机触发接口设置…" aria-busy="true">
            <div className="settings-kv-list" aria-hidden="true">
              <div className="settings-kv-row">
                <Skeleton className="h-4 w-14" />
                <Skeleton className="h-4 w-28" />
              </div>
              <div className="settings-kv-row">
                <Skeleton className="h-4 w-12" />
                <Skeleton className="h-4 w-24" />
              </div>
            </div>
            <div className="settings-fields" aria-hidden="true">
              <div className="settings-item-row settings-row-skeleton">
                <Skeleton className="h-4 w-14" />
                <Skeleton className="settings-skeleton-switch" />
              </div>
              <div className="settings-item-row settings-row-skeleton">
                <Skeleton className="h-4 w-14" />
                <Skeleton className="settings-skeleton-control" />
              </div>
            </div>
            <div className="settings-form-actions is-end" aria-hidden="true">
              <Skeleton className="h-9 w-20 rounded-md" />
              <Skeleton className="h-9 w-16 rounded-md" />
            </div>
          </div>
        ) : view ? (
          <form
            aria-label="本机触发接口设置表单"
            onSubmit={(event): void => {
              event.preventDefault()
              void save()
            }}
          >
            <div className="settings-kv-list">
              <div className="settings-kv-row">
                <span className="settings-kv-key">状态</span>
                <span className="settings-kv-value">{statusText}</span>
              </div>
              <div className="settings-kv-row">
                <span className="settings-kv-key">令牌</span>
                <span className="settings-kv-value">{tokenText}</span>
              </div>
            </div>
            <div className="settings-fields">
              <SettingsSwitchRow id="automation-api-enabled" label="启用" checked={enabled} disabled={controlsDisabled} onChange={setEnabled} />
              <div className="settings-item-row">
                <span className="settings-item-copy">
                  <label className="settings-row-name" htmlFor="automation-api-port">
                    端口
                  </label>
                </span>
                <PortCombobox
                  id="automation-api-port"
                  value={port}
                  savedPort={view.port}
                  disabled={controlsDisabled}
                  invalid={portInvalid}
                  validationId={portInvalid ? 'automation-api-port-error' : undefined}
                  onValueChange={setPort}
                />
              </div>
            </div>
            {portInvalid ? (
              <FieldError id="automation-api-port-error" className="settings-row-error">
                {portResult.message}
              </FieldError>
            ) : null}
            <div className="settings-form-actions is-end">
              <Button type="button" variant="outline" disabled={rotateDisabled} title={rotateAvailable ? undefined : '启用并保存生成令牌后可轮换令牌'} onClick={(): void => void save(true)}>
                轮换令牌
              </Button>
              <Button type="submit" disabled={saveDisabled} aria-busy={busy}>
                保存
              </Button>
            </div>
            {busy ? <SettingsStatusLine>正在等待确认…</SettingsStatusLine> : null}
          </form>
        ) : loadError ? (
          <>
            <SettingsStatusLine error>{loadError}</SettingsStatusLine>
            <div className="settings-form-actions is-end">
              <SettingsQuietButton disabled={loading || busy} onClick={reload}>
                重试
              </SettingsQuietButton>
            </div>
          </>
        ) : null}
      </section>
    </section>
  )
}

/** Keyed panel so profile scope changes reload local trigger state and clear one-time tokens. */
export const AutomationApiSettingsPanel = ({ scopeId, generation }: LocalScopeInput): ReactElement => (
  <AutomationApiSettingsForm key={`${scopeId}:${generation}`} scopeId={scopeId} generation={generation} />
)
