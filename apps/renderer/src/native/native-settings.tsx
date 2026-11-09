import { useEffect, useId, useState, type ReactElement } from 'react'
import type { NativeApps, NativeSelection, NativeStatus } from '@workspace/contracts'
import { Button } from '@workspace/ui/components/button'
import { Input } from '@workspace/ui/components/input'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Badge } from '@workspace/ui/components/badge'

/** OS trust and identity consent are intentionally separate user decisions. */
export const NativeSettings = (): ReactElement => {
  const selectorId = useId()
  const [status, setStatus] = useState<NativeStatus | null>(null)
  const [apps, setApps] = useState<NativeApps>([])
  const [selector, setSelector] = useState('')
  const [selection, setSelection] = useState<NativeSelection | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    const refresh = (): void => {
      void window.harness
        ?.getNativeStatus()
        .then((value): void => {
          if (active) setStatus(value)
        })
        .catch((error: unknown): void => {
          if (active) setError(String(error))
        })
    }
    const unsubscribe = window.harness?.onNativeChanged(refresh)
    refresh()
    return (): void => {
      active = false
      unsubscribe?.()
    }
  }, [])
  const run = async (operation: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch (error: unknown) {
      setError(error instanceof Error ? error.message : '原生应用设置失败。')
    } finally {
      setBusy(false)
    }
  }
  const ready = !!window.harness && status?.phase === 'ready'
  const details = status?.os.details
  const launch = details && typeof details === 'object' && !Array.isArray(details) ? details.launchApplication : undefined
  const launchApp = launch && typeof launch === 'object' && !Array.isArray(launch) ? launch : undefined
  return (
    <section aria-label="原生应用权限" className="settings-section">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-medium">原生应用权限</h2>
        <Button
          variant="outline"
          disabled={busy || !window.harness}
          onClick={() =>
            void run(async () => {
              setStatus(await window.harness!.getNativeStatus())
            })
          }
        >
          刷新权限
        </Button>
      </div>
      <p role="status" className="text-muted-foreground text-sm">
        {status?.message ?? '正在读取原生资源…'}
      </p>
      <div className="flex flex-wrap gap-4">
        {(['accessibility', 'screenRecording'] as const).map((permission) => (
          <div key={permission} className="flex flex-col items-start gap-2">
            <p className="text-sm">
              {permission === 'accessibility' ? 'macOS 辅助功能' : 'macOS 屏幕录制'} <Badge variant="secondary">{status?.os[permission] ? '已授予' : '未授予'}</Badge>
            </p>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!ready || busy || status?.os[permission]}
                onClick={() =>
                  void run(async () => {
                    setStatus(await window.harness!.setNativeOsPermission({ permission, action: 'request' }))
                  })
                }
              >
                请求系统权限
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={!ready || busy}
                onClick={() =>
                  void run(async () => {
                    setStatus(await window.harness!.setNativeOsPermission({ permission, action: 'settings' }))
                  })
                }
              >
                系统设置
              </Button>
            </div>
          </div>
        ))}
      </div>
      <p className="text-muted-foreground text-sm">系统可能将权限归于启动应用（例如 Terminal）。更改系统权限后刷新，再重新观察。当前为未签名开发交付，尚未验证正式签名与公证包。</p>
      {launchApp ? (
        <p className="text-muted-foreground text-xs">
          系统报告的启动应用：{typeof launchApp.name === 'string' ? launchApp.name : ''} · {typeof launchApp.path === 'string' ? launchApp.path : ''}
        </p>
      ) : null}
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={selectorId}>应用名称、Bundle ID 或绝对路径</FieldLabel>
          <Input
            id={selectorId}
            value={selector}
            onChange={(event) => {
              setSelector(event.target.value)
              setSelection(null)
            }}
            placeholder="例如 com.example.NativeSample"
          />
        </Field>
      </FieldGroup>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={!ready || busy}
          onClick={() =>
            void run(async () => {
              setApps(await window.harness!.discoverNativeApps({}))
            })
          }
        >
          运行中的应用
        </Button>
        <Button
          variant="outline"
          disabled={!ready || busy || !selector.trim()}
          onClick={() =>
            void run(async () => {
              setApps(await window.harness!.discoverNativeApps({ query: selector.trim() }))
            })
          }
        >
          搜索已安装应用
        </Button>
        <Button
          disabled={!ready || busy || !selector.trim()}
          onClick={() =>
            void run(async () => {
              setSelection(await window.harness!.inspectNativeApp({ selector: selector.trim() }))
            })
          }
        >
          核对应用身份
        </Button>
      </div>
      {apps.length ? (
        <ul className="flex max-h-52 flex-col gap-1 overflow-auto">
          {apps.map((app) => (
            <li key={`${app.id}/${app.pid ?? app.path}`}>
              <Button
                variant="ghost"
                onClick={() => {
                  setSelector(app.path ?? String(app.pid ?? app.id))
                  setSelection(null)
                }}
              >
                {app.displayName} · {app.isRunning ? '运行中' : '已安装'}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {selection ? (
        <div className="flex flex-col gap-3 rounded-md border p-4">
          <p className="font-medium">{selection.identity.name}</p>
          <p className="text-muted-foreground text-sm break-all">{selection.bundleId ?? selection.identity.executablePath ?? selection.identity.id}</p>
          <p className="text-sm">允许在本机此 Profile 中启动、观察、截图和控制应用。相同 Bundle ID 的全部副本共享许可；无 Bundle ID 时按可执行路径。此身份不认证发布者。</p>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  setStatus(await window.harness!.decideNativeConsent({ selectionId: selection.selectionId, decision: 'always' }))
                  setSelection(null)
                })
              }
            >
              始终允许此应用
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  setStatus(await window.harness!.decideNativeConsent({ selectionId: selection.selectionId, decision: 'deny' }))
                  setSelection(null)
                })
              }
            >
              拒绝此应用
            </Button>
          </div>
        </div>
      ) : null}
      <ul className="flex flex-col gap-3">
        {status?.applications.map((app) => (
          <li key={app.identity.id} className="flex items-start justify-between gap-3 rounded-md border p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">
                {app.identity.name} <Badge variant="secondary">{app.always ? '持久允许' : Object.values(app.sessions).includes('allow') ? 'Session 许可' : '已拒绝 / 撤销'}</Badge>
              </p>
              <p className="text-muted-foreground mt-1 text-xs break-all">{app.identity.executablePath ?? app.identity.id}</p>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  setStatus(await window.harness!.revokeNativeConsent({ id: app.identity.id }))
                })
              }
            >
              撤销全部副本
            </Button>
          </li>
        ))}
      </ul>
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </section>
  )
}
