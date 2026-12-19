import type { SandboxSupport } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { useEffect, useState, type ReactElement } from 'react'
import { getDesktopBridge } from '../app/clients/settings.ts'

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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-medium">进程沙箱</h2>
        <Button variant="outline" size="sm" onClick={(): void => setRevision((value) => value + 1)}>
          刷新支持状态
        </Button>
      </div>
      {error ? (
        <p role="alert">无法读取进程沙箱状态。</p>
      ) : status ? (
        <>
          <p role="status">
            {status.platform} / {status.arch} · {status.runner} · {status.enforcement} · {status.available ? '组件可用，执行时核验' : '受限执行不可用'}
          </p>
          <p className="text-sm">
            bash {status.shells.bash ? '可用' : '缺失'} · pwsh {status.shells.pwsh ? '可用' : '缺失'} · PTY {status.shells.pty ? '可用' : '缺失'}
          </p>
          {status.missing.length ? (
            <ul className="list-inside list-disc text-sm">
              {status.missing.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          ) : null}
          <p className="text-muted-foreground text-sm">{status.boundary}</p>
        </>
      ) : (
        <p role="status">{getDesktopBridge() ? '正在检查进程资源…' : '桌面应用中可用'}</p>
      )}
    </section>
  )
}
