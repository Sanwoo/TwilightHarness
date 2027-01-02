/** Settings-page state coordination and tab scroll anchoring. */

import { useLayoutEffect, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import { settleAsync } from '../app/async-result.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { savePreferences, type PreferencesUpdater } from './preferences.ts'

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

/** Own preference persistence state. */
export const useSettingsPageState = () => {
  const [pending, setPending] = useState(0)
  const updatePreferences = async (update: PreferencesUpdater): Promise<void> => {
    setPending((count) => count + 1)
    const outcome = await settleAsync(() => savePreferences(update))
    if (!outcome.ok) toast.error(`偏好设置未保存：${ipcErrorMessage(outcome.error, '请检查磁盘空间或权限后重试。')}`, { id: 'preferences-save' })
    setPending((count) => count - 1)
  }
  return { saving: pending > 0, updatePreferences }
}
