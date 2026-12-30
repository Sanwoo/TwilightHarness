import { ipcErrorMessage } from '../app/ipc-error.ts'
import { useMutation } from '@tanstack/react-query'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { useState, type ReactElement } from 'react'
import { localQueries } from '../app/query-client.ts'
import { getDesktopBridge } from '../app/clients/settings.ts'
import { NativePermissionsSection } from './native-settings-parts.tsx'
import { useNativeStatusState } from './native-status-state.ts'
import { SettingsTextButton } from './settings-feedback.tsx'
import { SettingsPageHeader } from './settings-page-header.tsx'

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
  const { status, setStatus, error: readError, refreshStatus, refreshing } = useNativeStatusState()
  const { error, busy, run } = useNativeMutation()
  const bridge = getDesktopBridge()
  const ready = !!bridge && status?.phase === 'ready'
  const loading = !!bridge && !status && (refreshing || !readError)
  return (
    <div className="settings-column">
      <section aria-label="原生系统权限" className="settings-view">
        <SettingsPageHeader
          title="系统权限"
          action={
            <SettingsTextButton disabled={busy || refreshing || !bridge} aria-busy={refreshing} onClick={refreshStatus}>
              刷新
            </SettingsTextButton>
          }
        />
        <NativePermissionsSection status={status} loading={loading} refreshing={refreshing} ready={ready} busy={busy} run={run} setStatus={setStatus} />
        <NativeNotice message={error || readError} />
      </section>
    </div>
  )
}
