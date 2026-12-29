/** Local automation HTTP API settings, status and one-time token display. */
import { DEFAULT_AUTOMATION_API_PORT, type AutomationApiView, type LocalScopeInput } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { useEffect, useState, type ReactElement } from 'react'
import { desktopClient } from '../app/clients/settings.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { SettingsLoadingSkeleton, SettingsQuietButton, SettingsStatusLine, SettingsSwitchRow } from './settings-feedback.tsx'

const AutomationApiSettingsForm = ({ scopeId, generation }: LocalScopeInput): ReactElement => {
  const [reloadVersion, setReloadVersion] = useState(0)
  const [view, setView] = useState<AutomationApiView | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [enabled, setEnabled] = useState(false)
  const [port, setPort] = useState(String(DEFAULT_AUTOMATION_API_PORT))
  const [manageSchedules, setManageSchedules] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [token, setToken] = useState<string | null>(null)
  const [copyMessage, setCopyMessage] = useState('')
  const [copyError, setCopyError] = useState('')

  useEffect(() => {
    let active = true
    void desktopClient
      .getAutomationApi({ scopeId, generation })
      .then((loaded): void => {
        if (!active) return
        setView(loaded)
        setEnabled(loaded.enabled)
        setPort(String(loaded.port))
        setManageSchedules(loaded.manageSchedules)
      })
      .catch((failure: unknown): void => {
        if (active) setLoadError(ipcErrorMessage(failure, '无法读取自动化 API 设置，请重试。'))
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
    setManageSchedules(false)
    setMessage('')
    setError('')
    setToken(null)
    setCopyMessage('')
    setCopyError('')
    setReloadVersion((saved) => saved + 1)
  }

  const portText = port.trim()
  const portNumber = Number(portText)
  const portInvalid = !/^\d+$/.test(portText) || !Number.isInteger(portNumber) || portNumber < 1024 || portNumber > 65535
  const portValue = portInvalid ? null : portNumber
  const controlsDisabled = loading || busy || !view
  const saveDisabled = controlsDisabled || portInvalid
  const rotateAvailable = !!view && (view.enabled || view.tokenConfigured)
  const rotateDisabled = controlsDisabled || !rotateAvailable || portInvalid
  const endpoint = view?.running && view.boundPort !== null ? `http://127.0.0.1:${view.boundPort}` : null

  const save = async (rotateToken = false): Promise<void> => {
    if (!view || busy || portValue === null) return
    setBusy(true)
    setError('')
    setMessage('')
    setCopyMessage('')
    setCopyError('')
    try {
      const result = await desktopClient.saveAutomationApi({
        scopeId,
        generation,
        expectedRevision: view.revision,
        settings: { enabled, port: portValue, manageSchedules },
        ...(rotateToken ? { rotateToken: true } : {}),
      })
      setView(result.view)
      setEnabled(result.view.enabled)
      setPort(String(result.view.port))
      setManageSchedules(result.view.manageSchedules)
      setToken(result.token ?? null)
      setMessage(
        rotateToken
          ? result.view.enabled
            ? '令牌已轮换，旧令牌已失效。'
            : '令牌已轮换，自动化 API 已停用。旧令牌已失效。'
          : result.token
            ? '自动化 API 已启用并生成新令牌。'
            : result.view.enabled
              ? '自动化 API 设置已保存。'
              : '自动化 API 已停用。',
      )
    } catch (failure: unknown) {
      setError(ipcErrorMessage(failure, '自动化 API 设置未保存，请重试。'))
    } finally {
      setBusy(false)
    }
  }

  const copyToken = async (): Promise<void> => {
    if (!token) return
    setCopyMessage('')
    setCopyError('')
    try {
      await navigator.clipboard.writeText(token)
      setCopyMessage('已复制到剪贴板。')
    } catch {
      setCopyError('复制失败，请手动选择令牌并复制。')
    }
  }

  return (
    <section aria-label="自动化 API" className="settings-view" aria-busy={loading || busy}>
      <section aria-label="服务状态" className="settings-section">
        <div className="settings-section-head">
          <h3 className="settings-section-title">服务状态</h3>
          <SettingsQuietButton disabled={loading || busy} onClick={reload}>
            刷新状态
          </SettingsQuietButton>
        </div>
        {loading ? (
          <SettingsLoadingSkeleton label="正在读取自动化 API 设置…" rows={3} />
        ) : view ? (
          <div className="settings-kv-list">
            <div className="settings-kv-row">
              <span className="settings-kv-key">启用状态</span>
              <span className="settings-kv-value">{view.enabled ? '已启用' : '已停用'}</span>
            </div>
            <div className="settings-kv-row">
              <span className="settings-kv-key">配置端口</span>
              <span className="settings-kv-value">{view.port}</span>
            </div>
            <div className="settings-kv-row">
              <span className="settings-kv-key">服务状态</span>
              <span className="settings-kv-value">{!view.enabled ? '已停用' : endpoint ? `运行中 · ${endpoint}` : '未运行'}</span>
            </div>
            <div className="settings-kv-row">
              <span className="settings-kv-key">日程管理</span>
              <span className="settings-kv-value">{view.manageSchedules ? '已启用' : '已关闭'}</span>
            </div>
            <div className="settings-kv-row">
              <span className="settings-kv-key">令牌状态</span>
              <span className="settings-kv-value">{view.tokenConfigured ? '已配置' : '未配置'}</span>
            </div>
            {view.tokenHint ? (
              <div className="settings-kv-row">
                <span className="settings-kv-key">令牌提示</span>
                <span className="settings-kv-value is-muted break-all">{view.tokenHint}</span>
              </div>
            ) : null}
          </div>
        ) : null}
        {loadError ? <SettingsStatusLine error>{loadError}</SettingsStatusLine> : null}
      </section>

      {view ? (
        <form
          aria-label="自动化 API 设置表单"
          onSubmit={(event): void => {
            event.preventDefault()
            void save()
          }}
        >
          <section aria-label="接口设置" className="settings-section">
            <h3 className="settings-section-title">接口设置</h3>
            <div className="settings-fields">
              <SettingsSwitchRow
                id="automation-api-enabled"
                label="启用自动化 API"
                description="仅绑定 127.0.0.1 回环地址，启用后所有请求必须携带 Bearer token。"
                descriptionId="automation-api-enabled-description"
                checked={enabled}
                disabled={controlsDisabled}
                onChange={setEnabled}
              />
              <SettingsSwitchRow
                id="automation-api-manage-schedules"
                label="允许通过 API 管理日程"
                description="默认关闭；开启后允许列出、创建、修改、暂停、恢复或删除仅会话/新会话提示词日程，仍不能管理固定命令/脚本、事件触发器或项目配置。关闭后立即撤销管理能力。"
                descriptionId="automation-api-manage-schedules-description"
                checked={manageSchedules}
                disabled={controlsDisabled}
                onChange={setManageSchedules}
              />
              <div className="settings-item-row">
                <span className="settings-item-copy">
                  <label className="settings-row-name" htmlFor="automation-api-port">
                    监听端口
                  </label>
                  <span className="settings-item-desc" id="automation-api-port-description">
                    端口范围 1024-65535，默认 {DEFAULT_AUTOMATION_API_PORT}；仅整数且只绑定 127.0.0.1 回环地址。
                  </span>
                </span>
                <span className="settings-row-input-group">
                  <Input
                    id="automation-api-port"
                    className="settings-row-input"
                    type="number"
                    min={1024}
                    max={65535}
                    step={1}
                    value={port}
                    disabled={controlsDisabled}
                    aria-invalid={portInvalid}
                    aria-describedby={portInvalid ? 'automation-api-port-error' : 'automation-api-port-description'}
                    onChange={(event): void => setPort(event.target.value)}
                  />
                </span>
              </div>
            </div>
            {portInvalid ? (
              <FieldError id="automation-api-port-error" className="settings-row-error">
                端口必须为 1024-65535 的整数。
              </FieldError>
            ) : null}
            <div className="settings-form-actions">
              <Button type="submit" disabled={saveDisabled} aria-busy={busy}>
                启用/保存设置
              </Button>
              <Button type="button" variant="outline" disabled={rotateDisabled} title={rotateAvailable ? undefined : '启用自动化 API 并保存生成令牌后可轮换令牌'} onClick={(): void => void save(true)}>
                轮换令牌
              </Button>
            </div>
            {busy ? <SettingsStatusLine>正在等待主进程确认与保存…</SettingsStatusLine> : null}
            {message ? <SettingsStatusLine>{message}</SettingsStatusLine> : null}
            {error ? <SettingsStatusLine error>{error}</SettingsStatusLine> : null}
          </section>
        </form>
      ) : null}

      {token ? (
        <section aria-label="一次性新令牌" className="settings-section">
          <h3 className="settings-section-title">新令牌</h3>
          <p role="alert" className="settings-status-line">
            请立即复制保存，之后不再显示。
          </p>
          <Field className="settings-field">
            <FieldLabel htmlFor="automation-api-token">自动化 API 令牌</FieldLabel>
            <Input
              id="automation-api-token"
              className="font-mono"
              readOnly
              value={token}
              aria-describedby="automation-api-token-description"
              onFocus={(event): void => {
                event.currentTarget.select()
              }}
            />
            <FieldDescription id="automation-api-token-description">令牌仅保留在当前设置页面内存中；刷新、切换 Profile 或再次保存后会清除。</FieldDescription>
          </Field>
          <div className="settings-form-actions is-tight">
            <Button type="button" variant="outline" onClick={(): void => void copyToken()}>
              复制
            </Button>
          </div>
          {copyMessage ? <SettingsStatusLine>{copyMessage}</SettingsStatusLine> : null}
          {copyError ? <SettingsStatusLine error>{copyError}</SettingsStatusLine> : null}
        </section>
      ) : null}
    </section>
  )
}

/** Keyed panel so profile scope changes reload automation API state and clear one-time tokens. */
export const AutomationApiSettingsPanel = ({ scopeId, generation }: LocalScopeInput): ReactElement => (
  <AutomationApiSettingsForm key={`${scopeId}:${generation}`} scopeId={scopeId} generation={generation} />
)
