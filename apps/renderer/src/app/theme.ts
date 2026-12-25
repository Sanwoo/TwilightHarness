import { useLayoutEffect } from 'react'
import type { Preferences } from '@workspace/shared/shell'
import { usePreferenceView } from '../settings/preferences.ts'

/** Apply the confirmed preference to all surfaces, including portaled controls. */
export const applyTheme = (preference: NonNullable<Preferences['theme']>): void => {
  const dark = preference === 'dark' || (preference === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.classList.toggle('dark', dark)
  document.documentElement.dataset.theme = preference
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
}

/** Observe only the theme preference; system changes never rewrite the saved selection. */
export const useTheme = (): NonNullable<Preferences['theme']> => {
  const theme = usePreferenceView((state) => state.preferences.theme ?? 'system')
  useLayoutEffect((): (() => void) | undefined => {
    applyTheme(theme)
    if (theme !== 'system') return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const update = (): void => applyTheme('system')
    media.addEventListener('change', update)
    return (): void => media.removeEventListener('change', update)
  }, [theme])
  return theme
}
