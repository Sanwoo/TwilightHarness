import { createSessionDraft } from '../app/session-draft.ts'
import { useLocalView } from '../app/local-state.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { useMutation } from '@tanstack/react-query'
import type { NativeApps, NativeSelection, NativeStatus } from '@workspace/shared/capabilities'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { ChevronLeft } from 'lucide-react'
import { useEffect, useId, useState, type ReactElement } from 'react'
import { localQueries } from '../app/query-client.ts'
import { desktopClient, getDesktopBridge } from '../app/clients/settings.ts'
import { NativeApplicationList, NativePermissionsSection, NativeSelectionDetail, NativeTroubleshooting } from './native-settings-parts.tsx'
import { NativeDiscoverySection } from './native-discovery-section.tsx'

const platformLabel = (platform: string | undefined): string => (platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : platform === 'linux' ? 'Linux' : platform || '本机')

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
    <div className="settings-column">
      {selection ? (
        <section aria-label="原生应用权限" className="settings-view">
          <button type="button" className="settings-back" onClick={(): void => setSelection(null)}>
            <ChevronLeft aria-hidden="true" />
            <span>应用权限</span>
          </button>
          <header className="settings-view-head">
            <h2 className="settings-page-title">{selection.identity.name}</h2>
            <p className="settings-page-subtitle">原生应用 · {platformLabel(status?.platform)}</p>
          </header>
          <NativeSelectionDetail selection={selection} busy={busy} run={run} setStatus={setStatus} setSelection={setSelection} />
          {error || readError ? (
            <Alert variant="destructive" className="settings-notice">
              <AlertDescription>{error || readError}</AlertDescription>
            </Alert>
          ) : null}
        </section>
      ) : (
        <section aria-label="原生应用权限" className="settings-view">
          <header className="settings-view-head is-top">
            <h2 className="settings-page-title">应用权限</h2>
            <p className="settings-page-subtitle">允许 Twilight 使用系统能力并控制其他应用</p>
          </header>
          <NativePermissionsSection status={status} ready={ready} busy={busy} run={run} setStatus={setStatus} onRefresh={refreshStatus} />
          <NativeApplicationList applications={status?.applications ?? []} busy={busy} run={run} setStatus={setStatus} />
          <NativeDiscoverySection selectorId={selectorId} selector={selector} apps={apps} ready={ready} busy={busy} run={run} setSelector={setSelector} setApps={setApps} setSelection={setSelection} />
          <NativeTroubleshooting details={status?.os.details} />
          {error || readError ? (
            <Alert variant="destructive" className="settings-notice">
              <AlertDescription>{error || readError}</AlertDescription>
            </Alert>
          ) : null}
        </section>
      )}
    </div>
  )
}
