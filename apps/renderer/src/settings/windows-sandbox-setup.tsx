/**
 * Module: renderer/settings/windows-sandbox-setup
 * Responsibility: compact Windows sandbox setup status with install, confirmed uninstall and refresh actions.
 * Boundary: mounted on Windows clients only; fixed no-input IPC calls own all provisioning work.
 */
import type { WindowsSandboxSetupStatus } from '@workspace/shared/capabilities'
import { useEffect, useRef, useState, type ReactElement } from 'react'
import { toast } from 'sonner'
import { settleAsync } from '../app/async-result.ts'
import { desktopClient } from '../app/clients/settings.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { SettingsStatusLine, SettingsTextButton } from './settings-feedback.tsx'

type Pending = 'loading' | 'install' | 'uninstall' | null
type OperationResult = 'success' | 'cancelled' | 'failed'

const operationResultOf = (status: WindowsSandboxSetupStatus): OperationResult | undefined => {
  const value = (status as WindowsSandboxSetupStatus & { operationResult?: unknown }).operationResult
  return value === 'success' || value === 'cancelled' || value === 'failed' ? value : undefined
}

type MutationKind = 'install' | 'uninstall'

const mutationFallback = (kind: MutationKind): string => (kind === 'install' ? '安装 Windows 沙箱组件失败，请重试。' : '卸载 Windows 沙箱组件失败，请重试。')

const reportMutationResult = (kind: MutationKind, next: WindowsSandboxSetupStatus): void => {
  const fallback = mutationFallback(kind)
  const result = operationResultOf(next)
  if (result === 'cancelled') {
    toast.info(next.message || (kind === 'install' ? '已取消安装 Windows 沙箱组件。' : '已取消卸载 Windows 沙箱组件。'), { id: 'windows-sandbox-setup' })
    return
  }
  if (result === 'failed') {
    toast.error(next.message || fallback, { id: 'windows-sandbox-setup' })
    return
  }
  const succeeded = kind === 'install' ? next.installed && next.versionMatches : !next.installed
  const legacyCancelled = result === undefined && next.message.includes('取消')
  if (legacyCancelled) toast.info(next.message, { id: 'windows-sandbox-setup' })
  else if (result === 'success' || result === undefined) {
    if (succeeded) toast.success(kind === 'install' ? 'Windows 沙箱组件已安装。' : 'Windows 沙箱组件已卸载。', { id: 'windows-sandbox-setup' })
    else toast.error(next.message || fallback, { id: 'windows-sandbox-setup' })
  }
}

/** Windows sandbox component status with install, refresh and confirmed uninstall actions. */
export const WindowsSandboxSetupSection = (): ReactElement | null => {
  const [status, setStatus] = useState<WindowsSandboxSetupStatus | null>(null)
  const [pending, setPending] = useState<Pending>('loading')
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [confirmingUninstall, setConfirmingUninstall] = useState(false)
  const mountedRef = useRef(true)
  const refreshRef = useRef<HTMLButtonElement>(null)
  const uninstallTriggerRef = useRef<HTMLButtonElement>(null)
  const cancelUninstallRef = useRef<HTMLButtonElement>(null)
  const restoreFocusRef = useRef(false)
  const restoreUninstallFocusRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return (): void => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    let active = true
    void settleAsync(async () => desktopClient.getWindowsSandboxSetup()).then((outcome): void => {
      if (!active || !mountedRef.current) return
      if (outcome.ok) {
        setStatus(outcome.value)
        setError('')
      } else {
        setError(ipcErrorMessage(outcome.error, '无法读取 Windows 沙箱状态，请重试。'))
      }
      setPending(null)
    })
    return (): void => {
      active = false
    }
  }, [reload])

  useEffect(() => {
    if (pending !== null) return
    const active = document.activeElement
    if (restoreFocusRef.current) {
      restoreFocusRef.current = false
      if (active === null || active === document.body) refreshRef.current?.focus()
      return
    }
    if (!restoreUninstallFocusRef.current) return
    restoreUninstallFocusRef.current = false
    if (active !== null && active !== document.body) return
    const trigger = uninstallTriggerRef.current
    if (trigger && !trigger.disabled) trigger.focus()
    else refreshRef.current?.focus()
  }, [pending])

  useEffect(() => {
    if (!confirmingUninstall) return
    cancelUninstallRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setConfirmingUninstall(false)
      uninstallTriggerRef.current?.focus()
    }
    document.addEventListener('keydown', onKeyDown)
    return (): void => {
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [confirmingUninstall])

  const reloadStatus = (): void => {
    if (pending !== null) return
    restoreFocusRef.current = true
    setConfirmingUninstall(false)
    setError('')
    setPending('loading')
    setReload((value) => value + 1)
  }

  const mutate = async (kind: MutationKind): Promise<void> => {
    if (pending !== null || !mountedRef.current) return
    if (kind === 'uninstall') restoreUninstallFocusRef.current = true
    setConfirmingUninstall(false)
    setPending(kind)
    setError('')
    const outcome = await settleAsync(async () => (kind === 'install' ? desktopClient.installWindowsSandbox() : desktopClient.uninstallWindowsSandbox()))
    if (!mountedRef.current) return
    if (!outcome.ok) {
      const message = ipcErrorMessage(outcome.error, mutationFallback(kind))
      setPending(null)
      setError(message)
      toast.error(message, { id: 'windows-sandbox-setup' })
      return
    }
    setStatus(outcome.value)
    setPending(null)
    reportMutationResult(kind, outcome.value)
  }

  if (status && !status.required) return null

  const ready = status?.installed === true && status.versionMatches
  const description = status?.message ?? (pending === 'loading' ? '正在读取 Windows 沙箱状态…' : '')

  return (
    <div role="group" aria-label="Windows 沙箱组件" aria-busy={pending !== null}>
      <div className="settings-item-row">
        <span className="settings-item-copy">
          <span className="settings-row-name">Windows 沙箱组件</span>
          {description ? (
            <span className="settings-item-desc" role="status">
              {description}
            </span>
          ) : null}
        </span>
        <span className="settings-row-actions">
          {status ? (
            ready ? (
              <SettingsTextButton
                key="uninstall"
                ref={uninstallTriggerRef}
                disabled={pending !== null}
                aria-busy={pending === 'uninstall'}
                aria-expanded={confirmingUninstall}
                onClick={(): void => setConfirmingUninstall(true)}
              >
                卸载 Windows 沙箱组件
              </SettingsTextButton>
            ) : (
              <SettingsTextButton key="install" disabled={pending !== null} aria-busy={pending === 'install'} onClick={(): void => void mutate('install')}>
                安装 Windows 沙箱组件
              </SettingsTextButton>
            )
          ) : null}
          <SettingsTextButton key="refresh" ref={refreshRef} disabled={pending !== null} aria-busy={pending === 'loading'} onClick={reloadStatus}>
            {status ? '刷新状态' : '重新读取'}
          </SettingsTextButton>
        </span>
      </div>
      {confirmingUninstall && status?.installed ? (
        <div
          role="alertdialog"
          aria-labelledby="windows-sandbox-uninstall-title"
          aria-describedby="windows-sandbox-uninstall-description"
          className="border-destructive/40 mt-2 grid gap-3 rounded-md border p-3 text-sm"
        >
          <div className="grid gap-1">
            <p id="windows-sandbox-uninstall-title" className="font-medium">
              确认卸载 Windows 沙箱组件？
            </p>
            <p id="windows-sandbox-uninstall-description" className="text-muted-foreground text-xs">
              卸载将移除机器级沙箱账户、WFP 网络规则及保留的目录 ACL 授权；之后需要重新通过 UAC 安装才能使用沙箱。
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <SettingsTextButton
              ref={cancelUninstallRef}
              disabled={pending !== null}
              onClick={(): void => {
                setConfirmingUninstall(false)
                uninstallTriggerRef.current?.focus()
              }}
            >
              取消卸载
            </SettingsTextButton>
            <SettingsTextButton danger disabled={pending !== null} aria-busy={pending === 'uninstall'} onClick={(): void => void mutate('uninstall')}>
              确认卸载
            </SettingsTextButton>
          </div>
        </div>
      ) : null}
      {error ? <SettingsStatusLine error>{error}</SettingsStatusLine> : null}
    </div>
  )
}
