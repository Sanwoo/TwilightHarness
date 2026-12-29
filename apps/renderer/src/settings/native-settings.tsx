import { ipcErrorMessage } from '../app/ipc-error.ts'
import { useMutation } from '@tanstack/react-query'
import type { NativeStatus } from '@workspace/shared/capabilities'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { useEffect, useState, type ReactElement } from 'react'
import { localQueries } from '../app/query-client.ts'
import { desktopClient, getDesktopBridge } from '../app/clients/settings.ts'
import { NativePermissionsSection } from './native-settings-parts.tsx'
import { SettingsTextButton } from './settings-feedback.tsx'

const useNativeStatusState = (): {
  status: NativeStatus | null
  setStatus: (status: NativeStatus) => void
  readError: string
  refreshStatus: () => void
} => {
  const [status, setStatus] = useState<NativeStatus | null>(null)
  const [readError, setReadError] = useState('')
  useEffect(() => {
    let active = true
    const refresh = (): void => {
      void getDesktopBridge()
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
    const unsubscribe = getDesktopBridge()?.onNativeChanged(refresh)
    refresh()
    return (): void => {
      active = false
      unsubscribe?.()
    }
  }, [])
  const refreshStatus = (): void => {
    void desktopClient.getNativeStatus().then(
      (value): void => {
        setStatus(value)
        setReadError('')
      },
      (error: unknown): void => setReadError(ipcErrorMessage(error, '原生权限读取失败。')),
    )
  }
  return { status, setStatus, readError, refreshStatus }
}

const useNativeMutation = () => {
  const [error, setError] = useState('')
  const { isPending: busy, mutate: run } = useMutation(
    {
      mutationFn: (operation: () => Promise<void>): Promise<void> => operation(),
      onMutate: (): void => setError(''),
      onError: (error: unknown): void => setError(ipcErrorMessage(error, '原生权限设置失败。')),
      retry: false,
      networkMode: 'always',
    },
    localQueries,
  )
  return { error, busy, run }
}

const NativeNotice = ({ message }: { message: string }): ReactElement | null =>
  message ? (
    <Alert variant="destructive" className="settings-notice">
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  ) : null

/** Native control depends only on macOS system permissions. */
export const NativeSettings = (): ReactElement => {
  const { status, setStatus, readError, refreshStatus } = useNativeStatusState()
  const { error, busy, run } = useNativeMutation()
  const ready = !!getDesktopBridge() && status?.phase === 'ready'
  return (
    <div className="settings-column">
      <section aria-label="原生系统权限" className="settings-view">
        <header className="settings-view-head is-top">
          <div className="settings-section-head">
            <h2 className="settings-page-title">系统权限</h2>
            <SettingsTextButton disabled={busy || !getDesktopBridge()} onClick={refreshStatus}>
              刷新
            </SettingsTextButton>
          </div>
        </header>
        <NativePermissionsSection status={status} ready={ready} busy={busy} run={run} setStatus={setStatus} />
        <NativeNotice message={error || readError} />
      </section>
    </div>
  )
}
