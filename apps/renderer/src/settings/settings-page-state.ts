/** Settings-page state coordination and tab scroll anchoring. */

import type { Preferences } from '@workspace/shared/shell'
import { useLayoutEffect, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import { settleAsync } from '../app/async-result.ts'
import { savePreferences } from './preferences.ts'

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
  const [saving, setSaving] = useState(false)
  const updatePreferences = async (next: Preferences): Promise<void> => {
    setSaving(true)
    const outcome = await settleAsync(() => savePreferences(next))
    if (!outcome.ok) toast.error('偏好保存未确认。请检查磁盘空间或权限后重试。', { id: 'preferences-save' })
    setSaving(false)
  }
  return { saving, updatePreferences }
}
