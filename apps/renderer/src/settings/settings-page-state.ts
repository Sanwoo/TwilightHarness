/** Settings-page state coordination, runtime status subscription and tab scroll anchoring. */

import type { Preferences, RuntimeStatus } from '@workspace/shared/shell'
import { useEffect, useLayoutEffect, type RefObject } from 'react'
import { getDesktopBridge } from '../app/clients/settings.ts'
import { savePreferences } from './preferences.ts'
import { useMergeState } from '../hooks/use-merge-state.ts'

interface SettingsPanelState {
  saving: boolean
  preferenceError: string | null
  status: RuntimeStatus | null
  error: string | null
  readError: string | null
}

type PanelUpdate = (update: Partial<SettingsPanelState> | ((state: SettingsPanelState) => Partial<SettingsPanelState>)) => void

/** Subscribe to runtime status while the execution runtime tab is active. */
const useRuntimeStatus = (tab: string, setPanel: PanelUpdate): void => {
  useEffect((): (() => void) | undefined => {
    const bridge = getDesktopBridge()
    if (!bridge || tab !== 'execution') return
    let active = true
    let pushed = false
    const unsubscribe = bridge.onStatus((value: SettingsPanelState['status']): void => {
      pushed = true
      setPanel({ status: value, readError: null })
    })
    /** Ignore an initial response after this component has unmounted. */
    void bridge
      .getStatus()
      .then((value: RuntimeStatus): void => {
        if (active && !pushed) setPanel({ status: value, readError: null })
      })
      .catch((): void => {
        if (active && !pushed) setPanel({ readError: '无法连接桌面 Runtime。' })
      })
    return (): void => {
      active = false
      unsubscribe()
    }
  }, [setPanel, tab])
}

/** Keep the active settings category visible in the navigation rail. */
export const useSettingsNavigationScroll = (navigation: RefObject<HTMLDivElement | null>, tab: string, vertical: boolean): void => {
  useLayoutEffect((): (() => void) | undefined => {
    const list = navigation.current
    if (!list) return
    const reveal = (): void => list.querySelector<HTMLElement>('[data-state="active"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(list)
    return (): void => observer.disconnect()
  }, [navigation, tab, vertical])
}

/** Own preference persistence feedback, runtime diagnostics and probe error state. */
export const useSettingsPageState = (tab: string) => {
  const [{ saving, preferenceError, status, error, readError }, setPanel] = useMergeState((): SettingsPanelState => ({
    saving: false,
    preferenceError: null,
    status: null,
    error: null,
    readError: null,
  }))
  useRuntimeStatus(tab, setPanel)
  /** Save a complete preference selection and display disk confirmation or failure. */
  const updatePreferences = async (next: Preferences): Promise<void> => {
    setPanel({ saving: true, preferenceError: null })
    try {
      await savePreferences(next)
    } catch {
      setPanel({ preferenceError: '偏好保存未确认。请检查本地存储并重新读取工作区，核对当前设置。' })
    } finally {
      setPanel({ saving: false })
    }
  }
  /** Request the predefined local probe and surface a failed IPC request. */
  const startProbe = async (): Promise<void> => {
    setPanel({ error: null })
    try {
      await getDesktopBridge()?.startProbe()
    } catch {
      setPanel({ error: '无法启动探针，请检查 Runtime 状态。' })
    }
  }
  return { saving, preferenceError, status, error, readError, updatePreferences, startProbe }
}
