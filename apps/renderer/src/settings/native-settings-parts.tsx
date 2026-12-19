/**
 * Module: renderer/settings/native-settings-parts
 * Responsibility: native permission, discovery, consent and granted application sections.
 * Boundary: presentational sections driven by native settings state and mutation callbacks.
 */
import type { ReactElement } from 'react'
import type { NativeApps, NativeSelection, NativeStatus } from '@workspace/shared/capabilities'
import { Badge } from '@workspace/ui/components/badge'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { desktopClient, getDesktopBridge } from '../app/clients/settings.ts'

type RunNativeOperation = (operation: () => Promise<void>) => void
type SetNativeStatus = (status: NativeStatus) => void
type SetNativeSelection = (selection: NativeSelection | null) => void

const permissionRows = ['accessibility', 'screenRecording'] as const

/** Native permissions heading, status line and manual refresh control. */
export const NativeSettingsHeader = ({ busy, status, onRefresh }: { busy: boolean; status: NativeStatus | null; onRefresh: () => void }): ReactElement => (
  <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-medium">原生应用权限</h2>
      <Button variant="outline" disabled={busy || !getDesktopBridge()} onClick={onRefresh}>
        刷新权限
      </Button>
    </div>
    <p role="status" className="text-muted-foreground text-sm">
      {status?.message ?? '正在读取原生资源…'}
    </p>
  </>
)

/** macOS accessibility and screen recording permission rows with request and settings actions. */
export const NativePermissions = ({
  status,
  ready,
  busy,
  run,
  setStatus,
}: {
  status: NativeStatus | null
  ready: boolean
  busy: boolean
  run: RunNativeOperation
  setStatus: SetNativeStatus
}): ReactElement => (
  <div className="settings-permissions">
    {permissionRows.map((permission) => (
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
                setStatus(await desktopClient.requestNativeOsPermission({ permission, action: 'request' }))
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
                setStatus(await desktopClient.requestNativeOsPermission({ permission, action: 'settings' }))
              })
            }
          >
            系统设置
          </Button>
        </div>
      </div>
    ))}
  </div>
)

/** Collapsible troubleshooting notes including the launch application reported by the OS. */
export const NativeTroubleshooting = ({ details }: { details: NativeStatus['os']['details'] | undefined }): ReactElement => {
  const launch = details && typeof details === 'object' && !Array.isArray(details) ? details.launchApplication : undefined
  const launchApp = launch && typeof launch === 'object' && !Array.isArray(launch) ? launch : undefined
  return (
    <details className="text-muted-foreground text-sm">
      <summary className="cursor-pointer">权限排查</summary>
      <p className="mt-2">系统可能将权限归于启动应用（例如 Terminal）。更改系统权限后刷新，再重新观察。</p>
      {launchApp ? (
        <p className="text-muted-foreground text-xs">
          系统报告的启动应用：{typeof launchApp.name === 'string' ? launchApp.name : ''} · {typeof launchApp.path === 'string' ? launchApp.path : ''}
        </p>
      ) : null}
    </details>
  )
}

/** Application selector input for native discovery and identity inspection. */
export const NativeSelectorField = ({ selectorId, selector, busy, setSelector }: { selectorId: string; selector: string; busy: boolean; setSelector: (selector: string) => void }): ReactElement => (
  <FieldGroup>
    <Field>
      <FieldLabel htmlFor={selectorId}>应用名称、Bundle ID 或绝对路径</FieldLabel>
      <Input id={selectorId} value={selector} disabled={busy} onChange={(event) => setSelector(event.target.value)} placeholder="例如 com.example.NativeSample" />
    </Field>
  </FieldGroup>
)

/** Actions to list running apps, search installed apps and inspect a selected application identity. */
export const NativeDiscoveryButtons = ({
  selector,
  ready,
  busy,
  run,
  setApps,
  setSelection,
}: {
  selector: string
  ready: boolean
  busy: boolean
  run: RunNativeOperation
  setApps: (apps: NativeApps) => void
  setSelection: SetNativeSelection
}): ReactElement => (
  <div className="flex flex-wrap gap-2">
    <Button
      variant="outline"
      disabled={!ready || busy}
      onClick={() =>
        void run(async () => {
          setApps(await desktopClient.discoverNativeApps({}))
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
          setApps(await desktopClient.discoverNativeApps({ query: selector.trim() }))
        })
      }
    >
      搜索已安装应用
    </Button>
    <Button
      disabled={!ready || busy || !selector.trim()}
      onClick={() =>
        void run(async () => {
          setSelection(await desktopClient.inspectNativeApp({ selector: selector.trim() }))
        })
      }
    >
      核对应用身份
    </Button>
  </div>
)

/** Discovered native applications that can populate the selector. */
export const NativeDiscoveredApps = ({ apps, busy, setSelector }: { apps: NativeApps; busy: boolean; setSelector: (selector: string) => void }): ReactElement | null =>
  apps.length ? (
    <ul className="flex max-h-52 flex-col gap-1 overflow-auto">
      {apps.map((app) => (
        <li key={`${app.id}/${app.pid ?? app.path}`}>
          <Button variant="ghost" disabled={busy} onClick={() => setSelector(app.path ?? String(app.pid ?? app.id))}>
            {app.displayName} · {app.isRunning ? '运行中' : '已安装'}
          </Button>
        </li>
      ))}
    </ul>
  ) : null

/** Selector, discovery controls and discovered application list for native app inspection. */
export const NativeApplicationDiscovery = ({
  selectorId,
  selector,
  apps,
  ready,
  busy,
  run,
  setSelector,
  setApps,
  setSelection,
}: {
  selectorId: string
  selector: string
  apps: NativeApps
  ready: boolean
  busy: boolean
  run: RunNativeOperation
  setSelector: (selector: string) => void
  setApps: (apps: NativeApps) => void
  setSelection: SetNativeSelection
}): ReactElement => (
  <>
    <NativeSelectorField selectorId={selectorId} selector={selector} busy={busy} setSelector={setSelector} />
    <NativeDiscoveryButtons selector={selector} ready={ready} busy={busy} run={run} setApps={setApps} setSelection={setSelection} />
    <NativeDiscoveredApps apps={apps} busy={busy} setSelector={setSelector} />
  </>
)

/** Inspected application identity consent card with always-allow and deny actions. */
export const NativeSelectionConsent = ({
  selection,
  busy,
  run,
  setStatus,
  setSelection,
}: {
  selection: NativeSelection
  busy: boolean
  run: RunNativeOperation
  setStatus: SetNativeStatus
  setSelection: SetNativeSelection
}): ReactElement => (
  <div className="flex flex-col gap-3 rounded-md border p-4">
    <p className="font-medium">{selection.identity.name}</p>
    <p className="text-muted-foreground text-sm break-all">{selection.bundleId ?? selection.identity.executablePath ?? selection.identity.id}</p>
    <p className="text-sm">允许在本机此 Profile 中启动、观察、截图和控制应用。相同 Bundle ID 的全部副本共享许可；无 Bundle ID 时按可执行路径。此身份不认证发布者。</p>
    <div className="flex flex-wrap gap-2">
      <Button
        disabled={busy}
        onClick={() =>
          void run(async () => {
            setStatus(await desktopClient.requestNativeConsent({ selectionId: selection.selectionId, decision: 'always' }))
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
            setStatus(await desktopClient.requestNativeConsent({ selectionId: selection.selectionId, decision: 'deny' }))
            setSelection(null)
          })
        }
      >
        拒绝此应用
      </Button>
    </div>
  </div>
)

/** Persisted per-application consents with a revocation action for all copies. */
export const NativeApplicationList = ({
  applications,
  busy,
  run,
  setStatus,
}: {
  applications: NativeStatus['applications']
  busy: boolean
  run: RunNativeOperation
  setStatus: SetNativeStatus
}): ReactElement => (
  <ul className="flex flex-col gap-3">
    {applications.map((app) => (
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
              setStatus(await desktopClient.revokeNativeConsent({ id: app.identity.id }))
            })
          }
        >
          撤销全部副本
        </Button>
      </li>
    ))}
  </ul>
)
