import { acceptBackgroundNotice, refreshBackgroundActivity, usePageVisible } from '../hooks/background-activity.ts'
import { useEffect } from 'react'
import { useProfileView } from '../app/profile-state.ts'
import { clearLocalView, refreshLocalView, acceptLocalNotice, acceptModelCatalogChange, useLocalView } from '../app/local-state.ts'
import { refreshWorkbench } from '../app/workbench-state.ts'
import { useWorkspaceShell } from '../app/workspace-shell.ts'

/** Read local profile metadata and attach to main's committed state, without a network login. */
export const useSessionObserver = (): void => {
  const visible = usePageVisible()
  const scopeId = useLocalView((state): string | undefined => state.snapshot?.scopeId)
  const generation = useLocalView((state): string | undefined => state.snapshot?.generation)
  useEffect((): (() => void) => {
    let active = true
    const unsubscribeCatalog = window.harness?.onModelCatalogChange(acceptModelCatalogChange)
    const unsubscribe = window.harness?.onLocalChange((notice): void => {
      acceptLocalNotice(notice)
      acceptBackgroundNotice(notice)
      if ('cleared' in notice) {
        useWorkspaceShell.setState({ creating: true, draft: '', sessionId: undefined, creatingSession: false, sessionError: '' })
        void refreshLocalView()
      }
    })
    void window.harness
      ?.getProfile()
      .then(async (profile): Promise<void> => {
        if (!active) return
        useProfileView.setState({ profile })
        useWorkspaceShell.setState({ welcomeOpen: !profile.hasApiKey })
        await refreshLocalView()
      })
      .catch((): void => {
        if (active) useLocalView.setState({ error: '本机 Profile 读取失败，请重试读取工作区。' })
      })
    return (): void => {
      active = false
      unsubscribe?.()
      unsubscribeCatalog?.()
      clearLocalView()
    }
  }, [])
  useEffect((): (() => void) | undefined => {
    if (!scopeId || generation === undefined || !visible) return
    const scope = { scopeId, generation }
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
    focus()
    window.addEventListener('focus', focus)
    return (): void => {
      active = false
      clearTimeout(timer)
      window.removeEventListener('focus', focus)
    }
  }, [scopeId, generation, visible])
}
