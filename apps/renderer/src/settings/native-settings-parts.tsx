/**
 * Module: renderer/settings/native-settings-parts
 * Responsibility: macOS system permission rows and actions.
 * Boundary: presentational sections driven by native settings state and mutation callbacks.
 */
import type { ReactElement } from 'react'
import type { NativeStatus } from '@workspace/shared/capabilities'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { desktopClient } from '../app/clients/settings.ts'
import { SettingsTextButton } from './settings-feedback.tsx'

export type RunNativeOperation = (operation: () => Promise<void>) => void
type SetNativeStatus = (status: NativeStatus) => void

const permissionRows = [
  { permission: 'accessibility', label: '辅助功能' },
  { permission: 'screenRecording', label: '屏幕录制' },
] as const

const NativePermissionRow = ({
  permission,
  label,
  status,
  ready,
  busy,
  run,
  setStatus,
}: {
  permission: 'accessibility' | 'screenRecording'
  label: string
  status: NativeStatus | null
  ready: boolean
  busy: boolean
  run: RunNativeOperation
  setStatus: SetNativeStatus
}): ReactElement => {
  const granted = status?.os[permission] === true
  return (
    <div className="settings-item-row" aria-busy={!status}>
      <div className="settings-item-copy">
        <span className="settings-row-name">{label}</span>
        {status ? <span className="settings-item-desc">{granted ? '已授权' : '未授权'}</span> : <Skeleton className="h-3 w-16" role="status" aria-busy="true" aria-label={`${label}状态读取中`} />}
      </div>
      {status ? <NativePermissionActions permission={permission} granted={granted} ready={ready} busy={busy} run={run} setStatus={setStatus} /> : null}
    </div>
  )
}

const NativePermissionActions = ({
  permission,
  granted,
  ready,
  busy,
  run,
  setStatus,
}: {
  permission: 'accessibility' | 'screenRecording'
  granted: boolean
  ready: boolean
  busy: boolean
  run: RunNativeOperation
  setStatus: SetNativeStatus
}): ReactElement => (
  <span className="settings-row-actions">
    {!granted ? (
      <SettingsTextButton
        disabled={!ready || busy}
        onClick={() =>
          void run(async () => {
            setStatus(await desktopClient.requestNativeOsPermission({ permission, action: 'request' }))
          })
        }
      >
        请求权限
      </SettingsTextButton>
    ) : null}
    <SettingsTextButton
      disabled={!ready || busy}
      onClick={() =>
        void run(async () => {
          setStatus(await desktopClient.requestNativeOsPermission({ permission, action: 'settings' }))
        })
      }
    >
      系统设置
    </SettingsTextButton>
  </span>
)

/** macOS accessibility and screen recording permission rows with request and settings actions. */
export const NativePermissionsSection = ({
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
  <section aria-label="系统权限" className="settings-section">
    {permissionRows.map(({ permission, label }) => (
      <NativePermissionRow key={permission} permission={permission} label={label} status={status} ready={ready} busy={busy} run={run} setStatus={setStatus} />
    ))}
    {status && status.phase !== 'ready' && status.message ? (
      <p role="status" className="settings-status-line">
        {status.message}
      </p>
    ) : null}
  </section>
)
