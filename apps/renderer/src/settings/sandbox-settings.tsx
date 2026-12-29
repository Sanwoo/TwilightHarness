import type { SandboxSupport } from '@workspace/shared/capabilities'
import { useEffect, useState, type ReactElement } from 'react'
import { getDesktopBridge } from '../app/clients/settings.ts'
import { SettingsLoadingSkeleton, SettingsStatusLine, SettingsTextButton } from './settings-feedback.tsx'

const ShellStatus = ({ name, available }: { name: string; available: boolean }): ReactElement => (
  <>
    {name} {available ? '可用' : <span className="is-missing">缺失</span>}
  </>
)

const SandboxStatusDetails = ({ status }: { status: SandboxSupport }): ReactElement => (
  <>
    <div className="settings-kv-list">
      <div className="settings-kv-row">
        <span className="settings-kv-key">平台</span>
        <span className="settings-kv-value">
          {status.platform} · {status.arch}
        </span>
      </div>
      <div className="settings-kv-row">
        <span className="settings-kv-key">沙箱驱动</span>
        <span className="settings-kv-value">{status.runner}</span>
      </div>
      <div className="settings-kv-row">
        <span className="settings-kv-key">受限执行</span>
        <span className="settings-kv-value">{status.available ? '可用，执行时核验' : '不可用'}</span>
      </div>
      <div className="settings-kv-row">
        <span className="settings-kv-key">Shell 与 PTY</span>
        <span className="settings-kv-value">
          <ShellStatus name="bash" available={status.shells.bash} /> · <ShellStatus name="pwsh" available={status.shells.pwsh} /> · <ShellStatus name="PTY" available={status.shells.pty} />
        </span>
      </div>
    </div>
    {status.missing.length ? <SettingsStatusLine error>缺失组件：{status.missing.join('、')}</SettingsStatusLine> : null}
    <p className="settings-status-line">{status.boundary}</p>
  </>
)

/** Process sandbox diagnostics rendered as a section inside the runtime environment view. */
export const SandboxPanel = (): ReactElement => {
  const [status, setStatus] = useState<SandboxSupport | null>(null)
  const [error, setError] = useState(false)
  const [revision, setRevision] = useState(0)
  useEffect((): (() => void) => {
    let active = true
    void getDesktopBridge()
      ?.getSandboxSupport()
      .then(
        (value): void => {
          if (active) {
            setStatus(value)
            setError(false)
          }
        },
        (): void => {
          if (active) setError(true)
        },
      )
    return (): void => {
      active = false
    }
  }, [revision])
  return (
    <section aria-label="进程沙箱" className="settings-section">
      <div className="settings-section-head">
        <h3 className="settings-section-title">进程沙箱</h3>
        <SettingsTextButton disabled={!getDesktopBridge()} onClick={(): void => setRevision((value) => value + 1)}>
          重新检查
        </SettingsTextButton>
      </div>
      {error ? (
        <p role="alert" className="settings-status-line is-error">
          无法读取进程沙箱状态。
        </p>
      ) : status ? (
        <SandboxStatusDetails status={status} />
      ) : getDesktopBridge() ? (
        <SettingsLoadingSkeleton label="正在检查进程资源…" rows={2} />
      ) : (
        <p role="status" className="settings-status-line">
          桌面应用中可用
        </p>
      )}
    </section>
  )
}
