/**
 * Module: renderer/settings/native-settings-parts
 * Responsibility: native permission, discovery, consent and granted application sections.
 * Boundary: presentational sections driven by native settings state and mutation callbacks.
 */
import type { ReactElement } from 'react'
import type { NativeSelection, NativeStatus } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { ChevronDown } from 'lucide-react'
import { desktopClient, getDesktopBridge } from '../app/clients/settings.ts'
import type { RunNativeOperation } from './native-discovery-section.tsx'

type SetNativeStatus = (status: NativeStatus) => void
type SetNativeSelection = (selection: NativeSelection | null) => void

const permissionRows = [
  { permission: 'accessibility', label: '辅助功能', purpose: '观察与控制本机应用' },
  { permission: 'screenRecording', label: '屏幕录制', purpose: '截图与查看窗口' },
] as const

const NativePermissionRow = ({
  permission,
  label,
  purpose,
  status,
  ready,
  busy,
  run,
  setStatus,
}: {
  permission: 'accessibility' | 'screenRecording'
  label: string
  purpose: string
  status: NativeStatus | null
  ready: boolean
  busy: boolean
  run: RunNativeOperation
  setStatus: SetNativeStatus
}): ReactElement => {
  const granted = status?.os[permission] === true
  return (
    <div className="settings-item-row">
      <span className="settings-item-copy">
        <span className="settings-row-name">{label}</span>
        <span className="settings-item-desc">{!status ? '读取中' : `${granted ? '已授权' : '未授权'} · 用于${purpose}`}</span>
      </span>
      <NativePermissionActions permission={permission} granted={granted} hasStatus={!!status} ready={ready} busy={busy} run={run} setStatus={setStatus} />
    </div>
  )
}

const NativePermissionActions = ({
  permission,
  granted,
  hasStatus,
  ready,
  busy,
  run,
  setStatus,
}: {
  permission: 'accessibility' | 'screenRecording'
  granted: boolean
  hasStatus: boolean
  ready: boolean
  busy: boolean
  run: RunNativeOperation
  setStatus: SetNativeStatus
}): ReactElement => (
  <span className="settings-row-actions">
    {hasStatus && !granted ? (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="settings-text-action"
        disabled={!ready || busy}
        onClick={() =>
          void run(async () => {
            setStatus(await desktopClient.requestNativeOsPermission({ permission, action: 'request' }))
          })
        }
      >
        请求权限
      </Button>
    ) : null}
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="settings-text-action"
      disabled={!ready || busy}
      onClick={() =>
        void run(async () => {
          setStatus(await desktopClient.requestNativeOsPermission({ permission, action: 'settings' }))
        })
      }
    >
      系统设置
    </Button>
  </span>
)

/** macOS accessibility and screen recording permission rows with request and settings actions. */
export const NativePermissionsSection = ({
  status,
  ready,
  busy,
  run,
  setStatus,
  onRefresh,
}: {
  status: NativeStatus | null
  ready: boolean
  busy: boolean
  run: RunNativeOperation
  setStatus: SetNativeStatus
  onRefresh: () => void
}): ReactElement => (
  <section aria-label="系统权限" className="settings-section">
    <div className="settings-section-head">
      <h3 className="settings-section-title">系统权限</h3>
      <Button type="button" variant="ghost" size="sm" className="settings-text-action" disabled={busy || !getDesktopBridge()} onClick={onRefresh}>
        刷新
      </Button>
    </div>
    {permissionRows.map(({ permission, label, purpose }) => (
      <NativePermissionRow key={permission} permission={permission} label={label} purpose={purpose} status={status} ready={ready} busy={busy} run={run} setStatus={setStatus} />
    ))}
    {status?.message ? (
      <p role="status" className="settings-status-line">
        {status.message}
      </p>
    ) : null}
  </section>
)

/** Collapsible troubleshooting notes including the launch application reported by the OS. */
export const NativeTroubleshooting = ({ details }: { details: NativeStatus['os']['details'] | undefined }): ReactElement => {
  const launch = details && typeof details === 'object' && !Array.isArray(details) ? details.launchApplication : undefined
  const launchApp = launch && typeof launch === 'object' && !Array.isArray(launch) ? launch : undefined
  return (
    <details className="settings-details">
      <summary>
        <span>权限排查</span>
        <ChevronDown aria-hidden="true" className="settings-details-chevron" />
      </summary>
      <div className="settings-details-body">
        <p className="settings-status-line">系统可能将权限归于启动应用（例如 Terminal）。更改系统权限后刷新，再重新观察。</p>
        {launchApp ? (
          <p className="settings-status-line">
            系统报告的启动应用：{typeof launchApp.name === 'string' ? launchApp.name : ''} · {typeof launchApp.path === 'string' ? launchApp.path : ''}
          </p>
        ) : null}
      </div>
    </details>
  )
}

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
  <section aria-label="已授权应用" className="settings-section">
    <h3 className="settings-section-title">已授权应用</h3>
    {applications.length ? (
      applications.map((app) => (
        <div key={app.identity.id} className="settings-item-row">
          <span className="settings-item-copy">
            <span className="settings-row-name">{app.identity.name}</span>
            <span className="settings-row-meta break-all">
              {app.identity.executablePath ?? app.identity.id} · {app.always ? '始终允许' : Object.values(app.sessions).includes('allow') ? '会话许可' : '已拒绝 / 撤销'}
            </span>
          </span>
          <span className="settings-row-actions">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="settings-text-action is-danger"
              title="撤销全部副本"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  setStatus(await desktopClient.revokeNativeConsent({ id: app.identity.id }))
                })
              }
            >
              撤销
            </Button>
          </span>
        </div>
      ))
    ) : (
      <p className="settings-status-line">尚无已授权应用。</p>
    )}
  </section>
)

/** Detail identity and consent actions for one inspected native application. */
export const NativeSelectionDetail = ({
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
  <section aria-label="应用授权" className="settings-section">
    <div className="settings-kv-list">
      <div className="settings-kv-row">
        <span className="settings-kv-key">Bundle ID</span>
        <span className="settings-kv-value">{selection.bundleId ?? '无'}</span>
      </div>
      <div className="settings-kv-row">
        <span className="settings-kv-key">可执行路径</span>
        <span className="settings-kv-value is-muted break-all">{selection.identity.executablePath ?? selection.identity.id}</span>
      </div>
    </div>
    <p className="settings-status-line" style={{ marginTop: 14 }}>
      允许在本机此 Profile 中启动、观察、截图和控制应用。相同 Bundle ID 的全部副本共享许可；无 Bundle ID 时按可执行路径。此身份不认证发布者。
    </p>
    <div className="settings-form-actions">
      <Button
        type="button"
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
        type="button"
        variant="ghost"
        className="settings-quiet-action"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            setStatus(await desktopClient.requestNativeConsent({ selectionId: selection.selectionId, decision: 'deny' }))
            setSelection(null)
          })
        }
      >
        拒绝
      </Button>
    </div>
  </section>
)
