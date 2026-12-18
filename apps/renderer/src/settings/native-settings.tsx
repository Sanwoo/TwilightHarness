import { createSessionDraft } from '../app/session-draft.ts'
import { useLocalView } from '../app/local-state.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { useMutation } from '@tanstack/react-query'
import type { NativeApps, NativeSelection, NativeStatus } from '@workspace/shared'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Badge } from '@workspace/ui/components/badge'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { useEffect, useId, useState, type ReactElement } from 'react'
import { localQueries } from '../app/query-client.ts'

const nativeDrafts = createSessionDraft<{ selector: string }>()

/** OS trust and identity consent are intentionally separate user decisions. */
export const NativeSettings = (): ReactElement => {
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const selectorId = useId()
  const [status, setStatus] = useState<NativeStatus | null>(null)
  const [apps, setApps] = useState<NativeApps>([])
  const local = useLocalView((state) => state.snapshot)
  const draft = nativeDrafts.useDraft(local, 'selector', { selector: '' })
  const { selector } = draft.value
  const setSelector = (selector: string): void => draft.change({ selector })
  const [selection, setSelection] = useState<NativeSelection | null>(null)
  useEffect(() => {
    let active = true
    const refresh = (): void => {
      void window.harness
        ?.getNativeStatus()
        .then((value): void => {
          if (active) {
            setStatus(value)
            setReadError('')
          }
        })
        .catch((error: unknown): void => {
          if (active) setReadError(ipcErrorMessage(error, '原生权限读取失败。'))
        })
    }
    const unsubscribe = window.harness?.onNativeChanged(refresh)
    refresh()
    return (): void => {
      active = false
      unsubscribe?.()
    }
  }, [])
  const { isPending: busy, mutate: run } = useMutation(
    {
      mutationFn: (operation: () => Promise<void>): Promise<void> => operation(),
      onMutate: (): void => setError(''),
      onError: (error: unknown): void => setError(ipcErrorMessage(error, '原生应用设置失败。')),
      retry: false,
      networkMode: 'always',
    },
    localQueries,
  )
  const ready = !!window.harness && status?.phase === 'ready'
  const details = status?.os.details
  const launch = details && typeof details === 'object' && !Array.isArray(details) ? details.launchApplication : undefined
  const launchApp = launch && typeof launch === 'object' && !Array.isArray(launch) ? launch : undefined
  return (
    <section aria-label="原生应用权限" className="settings-section">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-medium">原生应用权限</h2>
        <Button
          variant="outline"
          disabled={busy || !window.harness}
          onClick={(): void => {
            void window.harness!.getNativeStatus().then(
              (value): void => {
                setStatus(value)
                setReadError('')
              },
              (error: unknown): void => setReadError(ipcErrorMessage(error, '原生权限读取失败。')),
            )
          }}
        >
          刷新权限
        </Button>
      </div>
      <p role="status" className="text-muted-foreground text-sm">
        {status?.message ?? '正在读取原生资源…'}
      </p>
      <div className="settings-permissions">
        {(['accessibility', 'screenRecording'] as const).map((permission) => (
          <div key={permission} className="flex flex-col items-start gap-2">
            <p className="text-sm">
              {permission === 'accessibility' ? 'macOS 辅助功能' : 'macOS 屏幕录制'} <Badge variant="secondary">{!status ? '读取中' : status.os[permission] ? '已授予' : '未授予'}</Badge>
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!ready || busy || status?.os[permission]}
                onClick={() =>
                  void run(async () => {
                    setStatus(await window.harness!.requestNativeOsPermission({ permission, action: 'request' }))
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
                    setStatus(await window.harness!.requestNativeOsPermission({ permission, action: 'settings' }))
                  })
                }
              >
                系统设置
              </Button>
            </div>
          </div>
        ))}
      </div>
      <details className="text-muted-foreground text-sm">
        <summary className="cursor-pointer">权限排查</summary>
        <p className="mt-2">系统可能将权限归于启动应用（例如 Terminal）。更改系统权限后刷新，再重新观察。</p>
        {launchApp ? (
          <p className="text-muted-foreground text-xs">
            系统报告的启动应用：{typeof launchApp.name === 'string' ? launchApp.name : ''} · {typeof launchApp.path === 'string' ? launchApp.path : ''}
          </p>
        ) : null}
      </details>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={selectorId}>应用名称、Bundle ID 或绝对路径</FieldLabel>
          <Input
            id={selectorId}
            value={selector}
            disabled={busy}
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
                disabled={busy}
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
                  setStatus(await window.harness!.requestNativeConsent({ selectionId: selection.selectionId, decision: 'always' }))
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
                  setStatus(await window.harness!.requestNativeConsent({ selectionId: selection.selectionId, decision: 'deny' }))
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
          <li key={app.identity.id} className="flex flex-wrap items-start justify-between gap-3 rounded-xl border p-4">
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
      {error || readError ? (
        <Alert variant="destructive">
          <AlertDescription>{error || readError}</AlertDescription>
        </Alert>
      ) : null}
    </section>
  )
}
