import type { NativeStatus } from '@workspace/shared/capabilities'
import { useEffect } from 'react'
import { create } from 'zustand'
import { getDesktopBridge, type SettingsClient } from '../app/clients/settings.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'

interface NativeStatusView {
  status: NativeStatus | null
  error: string
  refreshing: boolean
}

const useNativeStatusView = create<NativeStatusView>()(() => ({ status: null, error: '', refreshing: false }))
let activeBridge: object | undefined
let users = 0
let unsubscribe: (() => void) | undefined
let epoch = 0
let sequence = 0

const readStatus = (bridge: SettingsClient, ownedEpoch: number): void => {
  if (ownedEpoch !== epoch) return
  const id = ++sequence
  useNativeStatusView.setState({ error: '', refreshing: true })
  void bridge.getNativeStatus().then(
    (status): void => {
      if (ownedEpoch !== epoch || id !== sequence) return
      useNativeStatusView.setState({ status, error: '', refreshing: false })
    },
    (error: unknown): void => {
      if (ownedEpoch !== epoch || id !== sequence) return
      useNativeStatusView.setState({ error: ipcErrorMessage(error, '原生权限状态读取失败，请刷新后重试。'), refreshing: false })
    },
  )
}

const attachNativeStatus = (bridge: SettingsClient): (() => void) => {
  if (activeBridge !== bridge) {
    unsubscribe?.()
    unsubscribe = undefined
    activeBridge = bridge
    epoch++
    sequence = 0
    useNativeStatusView.setState({ status: null, error: '', refreshing: false })
  }
  users++
  if (!unsubscribe) {
    const ownedEpoch = epoch
    unsubscribe = bridge.onNativeChanged((): void => readStatus(bridge, ownedEpoch))
    readStatus(bridge, ownedEpoch)
  }
  return (): void => {
    if (--users === 0) {
      epoch++
      sequence++
      unsubscribe?.()
      unsubscribe = undefined
      useNativeStatusView.setState({ refreshing: false })
    }
  }
}

const writeNativeStatus = (status: NativeStatus): void => {
  sequence++
  useNativeStatusView.setState({ status, error: '', refreshing: false })
}

/** Keep the latest native permission status cached across settings navigation and refreshes. */
export const useNativeStatusState = (): NativeStatusView & {
  setStatus: (status: NativeStatus) => void
  refreshStatus: () => void
} => {
  const bridge = getDesktopBridge()
  useEffect((): (() => void) | undefined => {
    if (!bridge || typeof bridge.getNativeStatus !== 'function' || typeof bridge.onNativeChanged !== 'function') return
    return attachNativeStatus(bridge)
  }, [bridge])
  const stored = useNativeStatusView()
  const matched = activeBridge === bridge
  return {
    status: matched ? stored.status : null,
    error: matched ? stored.error : '',
    refreshing: matched ? stored.refreshing : false,
    setStatus: (status): void => {
      if (bridge) writeNativeStatus(status)
    },
    refreshStatus: (): void => {
      if (!bridge) return
      readStatus(bridge, epoch)
    },
  }
}
