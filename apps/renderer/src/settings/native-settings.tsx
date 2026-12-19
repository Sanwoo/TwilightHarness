import { createSessionDraft } from '../app/session-draft.ts'
import { useLocalView } from '../app/local-state.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { useMutation } from '@tanstack/react-query'
import type { NativeApps, NativeSelection, NativeStatus } from '@workspace/shared/capabilities'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { useEffect, useId, useState, type ReactElement } from 'react'
import { localQueries } from '../app/query-client.ts'
import { desktopClient, getDesktopBridge } from '../app/clients/settings.ts'
import { NativeApplicationDiscovery, NativeApplicationList, NativePermissions, NativeSelectionConsent, NativeSettingsHeader, NativeTroubleshooting } from './native-settings-parts.tsx'

const nativeDrafts = createSessionDraft<{ selector: string }>()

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
      onError: (error: unknown): void => setError(ipcErrorMessage(error, '原生应用设置失败。')),
      retry: false,
      networkMode: 'always',
    },
    localQueries,
  )
  return { error, busy, run }
}

const useNativeSelector = () => {
  const local = useLocalView((state) => state.snapshot)
  const draft = nativeDrafts.useDraft(local, 'selector', { selector: '' })
  const [selection, setSelection] = useState<NativeSelection | null>(null)
  const { selector } = draft.value
  const setSelector = (value: string): void => {
    draft.change({ selector: value })
    setSelection(null)
  }
  return { selector, setSelector, selection, setSelection }
}

/** OS trust and identity consent are intentionally separate user decisions. */
export const NativeSettings = (): ReactElement => {
  const { status, setStatus, readError, refreshStatus } = useNativeStatusState()
  const { error, busy, run } = useNativeMutation()
  const { selector, setSelector, selection, setSelection } = useNativeSelector()
  const [apps, setApps] = useState<NativeApps>([])
  const selectorId = useId()
  const ready = !!getDesktopBridge() && status?.phase === 'ready'
  return (
    <section aria-label="原生应用权限" className="settings-section">
      <NativeSettingsHeader busy={busy} status={status} onRefresh={refreshStatus} />
      <NativePermissions status={status} ready={ready} busy={busy} run={run} setStatus={setStatus} />
      <NativeTroubleshooting details={status?.os.details} />
      <NativeApplicationDiscovery selectorId={selectorId} selector={selector} apps={apps} ready={ready} busy={busy} run={run} setSelector={setSelector} setApps={setApps} setSelection={setSelection} />
      {selection ? <NativeSelectionConsent selection={selection} busy={busy} run={run} setStatus={setStatus} setSelection={setSelection} /> : null}
      <NativeApplicationList applications={status?.applications ?? []} busy={busy} run={run} setStatus={setStatus} />
      {error || readError ? (
        <Alert variant="destructive">
          <AlertDescription>{error || readError}</AlertDescription>
        </Alert>
      ) : null}
    </section>
  )
}
