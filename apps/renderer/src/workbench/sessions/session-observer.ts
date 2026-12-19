import { useEffect, useRef } from 'react'
import { acceptLocalNotice, acceptModelCatalogChange, clearLocalView, refreshLocalView, useLocalView } from '../../app/local-state.ts'
import { clearProfile, refreshProfile, useProfileView } from '../../app/profile-state.ts'
import { refreshWorkbench } from '../workbench-state.ts'
import { useWorkspaceShell } from '../workspace-shell.ts'
import { acceptBackgroundNotice, refreshBackgroundActivity } from '../../automation/background-activity.ts'
import { usePageVisible } from '../../hooks/use-page-visible.ts'
import { getDesktopBridge } from '../../app/clients/sessions.ts'

const useSessionPolling = (scopeId: string | undefined, generation: string | undefined): void => {
  const lastVisible = useRef<string | null>(null)
  const visible = usePageVisible()
  useEffect((): (() => void) | undefined => {
    if (!scopeId || generation === undefined || !visible) return
    const scope = { scopeId, generation }
    const key = JSON.stringify([scopeId, generation])
    if (lastVisible.current === key) void refreshLocalView()
    lastVisible.current = key
    let active = true
    let pending = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = (): void => {
      if (pending || !active) return
      clearTimeout(timer)
      pending = true
      void refreshWorkbench(scope, 'poll').finally((): void => {
        pending = false
        if (active) timer = setTimeout(refresh, 3000)
      })
    }
    const focus = (): void => {
      void refreshLocalView()
      refreshBackgroundActivity()
      refresh()
    }
    refreshBackgroundActivity()
    refresh()
    window.addEventListener('focus', focus)
    return (): void => {
      active = false
      clearTimeout(timer)
      window.removeEventListener('focus', focus)
    }
  }, [scopeId, generation, visible])
}
/** Read local profile metadata and attach to main's committed state, without a network login. */
export const useSessionObserver = (): void => {
  const scopeId = useLocalView((state): string | undefined => state.snapshot?.scopeId)
  const generation = useLocalView((state): string | undefined => state.snapshot?.generation)
  useEffect((): (() => void) => {
    const offProfile = useProfileView.subscribe(({ profile }, previous) => {
      if (profile && profile.id !== previous.profile?.id) useWorkspaceShell.setState({ welcomeOpen: !profile.hasApiKey })
    })
    const unsubscribeCatalog = getDesktopBridge()?.onModelCatalogChange(acceptModelCatalogChange)
    const unsubscribe = getDesktopBridge()?.onLocalChange((notice): void => {
      acceptLocalNotice(notice)
      acceptBackgroundNotice(notice)
      if ('cleared' in notice) {
        clearProfile()
        void refreshProfile()
        useWorkspaceShell.setState({ creating: true, draft: '', sessionId: undefined, creatingSession: false, sessionError: '' })
        void refreshLocalView()
      }
    })
    if (getDesktopBridge()) {
      void refreshProfile()
      void refreshLocalView()
    }
    return (): void => {
      offProfile()
      clearProfile()
      unsubscribe?.()
      unsubscribeCatalog?.()
      clearLocalView()
    }
  }, [])
  useSessionPolling(scopeId, generation)
}
