import type { ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import { refreshProfile, useProfileView } from './profile-state.ts'
import { useQuitState } from './quit-state.ts'
import { reloadLocalData, useLocalView } from './local-state.ts'
import { useStorageRecovery } from './storage-recovery-state.ts'
import { useWorkbench } from '../workbench/workbench-state.ts'
import { openWorkspaceSession } from '../workbench/workspace-shell.ts'
import { changeResourceLayout, resourceSessionKey } from '../workbench/resources/resource-state.ts'
import { Outlet, useNavigate } from 'react-router'
import { SidebarProvider, SidebarInset } from '@workspace/ui/components/sidebar'
import { Toaster } from '@workspace/ui/components/sonner'
import { WorkspaceSidebar } from '../workbench/workspace-sidebar.tsx'
import { useSessionObserver } from '../workbench/sessions/session-observer.ts'
import { useTheme } from './theme.ts'
import { useQuitPreparation } from './quit-preparation.ts'
import { usePreferencesReady } from '../settings/preferences.ts'
import { RuntimeResourcesBanner } from '../workbench/resources/runtime-resources.tsx'

/** Share navigation and profile observation while routes own their independent content surfaces. */
export const AppLayout = (): ReactElement => {
  useSessionObserver()
  const theme = useTheme()
  const profileError = useProfileView((state) => state.error)
  const preparing = useQuitPreparation()
  const localReady = useLocalView((state) => state.snapshot !== null)
  const localBusy = useLocalView((state) => state.busy)
  const recoveryRequired = useStorageRecovery((state) => state.required)
  const recovering = useStorageRecovery((state) => state.recovering)
  const recoveryNotice = useStorageRecovery((state) => state.notice)
  const preferencesReady = usePreferencesReady()
  return (
    <SidebarProvider className="app-shell" inert={preparing} aria-busy={preparing} data-app-ready={localReady && preferencesReady ? 'true' : 'false'}>
      <a
        className="skip-link"
        href="#/"
        onClick={(event): void => {
          event.preventDefault()
          document.getElementById('workspace-main')?.focus()
        }}
      >
        跳至主要内容
      </a>
      <WorkspaceSidebar />
      <SidebarInset id="workspace-main" tabIndex={-1}>
        <PendingInputNotice />
        {profileError ? (
          <div role="alert" className="workspace-alert">
            {profileError}
            <Button variant="link" onClick={() => void refreshProfile()}>
              重试读取 Profile
            </Button>
          </div>
        ) : null}
        {recoveryRequired ? (
          <div role="alert" className="workspace-alert">
            本机存储写入失败，当前更改未保存。请检查磁盘空间或权限后重试。
            {recoveryNotice ? <span role="status">{recoveryNotice}</span> : null}
            {recovering ? <span role="status">正在重新加载…</span> : null}
            <Button variant="link" disabled={recovering || localBusy} aria-busy={recovering} onClick={() => void reloadLocalData()}>
              重新加载本机数据
            </Button>
          </div>
        ) : null}
        <RuntimeResourcesBanner />
        <Outlet />
      </SidebarInset>
      <Toaster theme={theme} />
    </SidebarProvider>
  )
}

const PendingInputNotice = (): ReactElement | null => {
  const input = useQuitState((state) => state.input)
  const local = useLocalView((state) => state.snapshot)
  const entry = useWorkbench((state) => (input ? state.snapshot?.sessions.entries.find((row) => row.id === input.conversationId && row.projectId === input.projectId) : undefined))
  const navigate = useNavigate()
  if (!input || !local || input.scopeId !== local.scopeId || input.generation !== local.generation) return null
  return (
    <div role="status" className="workspace-alert">
      退出前请处理附件或语音输入。
      {entry ? (
        <Button
          variant="link"
          onClick={() => {
            changeResourceLayout(resourceSessionKey({ ...input, taskId: entry.taskId }), { mode: 'hidden' })
            openWorkspaceSession(entry)
            void navigate('/')
            useQuitState.setState({ input: undefined })
          }}
        >
          打开会话 · {entry.title}
        </Button>
      ) : null}
      <Button variant="ghost" onClick={() => useQuitState.setState({ input: undefined })}>
        关闭提示
      </Button>
    </div>
  )
}
