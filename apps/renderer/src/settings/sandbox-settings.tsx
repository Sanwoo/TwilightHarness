import type { SandboxSupport } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { useEffect, useState, type ReactElement } from 'react'
import { getDesktopBridge } from '../app/clients/settings.ts'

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
        <span className="settings-kv-key">Runner</span>
        <span className="settings-kv-value">{status.runner}</span>
      </div>
      <div className="settings-kv-row">
        <span className="settings-kv-key">组件</span>
        <span className="settings-kv-value">{status.available ? '可用，执行时核验' : '受限执行不可用'}</span>
      </div>
      <div className="settings-kv-row">
        <span className="settings-kv-key">Shell 与 PTY</span>
        <span className="settings-kv-value">
          bash {status.shells.bash ? '可用' : '缺失'} · pwsh {status.shells.pwsh ? '可用' : '缺失'} · PTY {status.shells.pty ? '可用' : '缺失'}
        </span>
      </div>
    </div>
    {status.missing.length ? <p className="settings-status-line">缺失组件：{status.missing.join('、')}</p> : null}
    <p className="settings-status-line">{status.boundary}</p>
  </>
)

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
    <>
      <section aria-label="进程沙箱" className="settings-section">
        <h3 className="settings-section-title">支持状态</h3>
        {error ? (
          <p role="alert" className="settings-status-line is-error">
            无法读取进程沙箱状态。
          </p>
        ) : status ? (
          <SandboxStatusDetails status={status} />
        ) : (
          <p role="status" className="settings-status-line">
            {getDesktopBridge() ? '正在检查进程资源…' : '桌面应用中可用'}
          </p>
        )}
      </section>
      <div className="settings-form-actions">
        <Button type="button" onClick={(): void => setRevision((value) => value + 1)}>
          重新检查支持状态
        </Button>
      </div>
    </>
  )
}
