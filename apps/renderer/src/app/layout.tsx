import type { ReactElement } from 'react'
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
import { lazyContent } from './lazy-content.tsx'
import { useAppToasts } from './use-app-toasts.tsx'
import type { AppToastAction, AppToastSpec } from './app-toast.tsx'

const RuntimeResourcesToast = lazyContent(async () => ({ default: (await import('../workbench/resources/runtime-resources.tsx')).RuntimeResourcesToast }), '运行环境提醒', { fallback: null })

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
  const recoveryText = '本机存储写入失败，当前更改未保存。请检查磁盘空间或权限后重试。'
  const recoveryMessage = [recoveryText, ...(recoveryNotice ? [recoveryNotice] : []), ...(recovering ? ['正在重新加载…'] : [])].join('\n')
  const toasts: AppToastSpec[] = [
    ...(profileError
      ? [
          {
            id: 'profile-error',
            role: 'alert' as const,
            message: profileError,
            actions: [{ label: '重试读取 Profile', onClick: () => void refreshProfile() }],
          },
        ]
      : []),
    ...(recoveryRequired
      ? [
          {
            id: 'storage-recovery',
            role: 'alert' as const,
            message: recoveryMessage,
            title: recoveryMessage.replace(/\n/gu, ' '),
            actions: [
              {
                label: '重新加载本机数据',
                disabled: recovering || localBusy,
                busy: recovering,
                onClick: () => void reloadLocalData(),
              },
            ],
          },
        ]
      : []),
  ]
  useAppToasts(toasts)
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
        <RuntimeResourcesToast />
        <Outlet />
      </SidebarInset>
      <Toaster theme={theme} position="bottom-right" containerAriaLabel="通知" visibleToasts={4} />
    </SidebarProvider>
  )
}

const PendingInputNotice = (): null => {
  const input = useQuitState((state) => state.input)
  const local = useLocalView((state) => state.snapshot)
  const entry = useWorkbench((state) => (input ? state.snapshot?.sessions.entries.find((row) => row.id === input.conversationId && row.projectId === input.projectId) : undefined))
  const navigate = useNavigate()
  const visible = input !== undefined && local !== null && input.scopeId === local.scopeId && input.generation === local.generation
  const actions: AppToastAction[] = visible
    ? [
        ...(entry
          ? [
              {
                label: `打开会话 · ${entry.title}`,
                onClick: () => {
                  changeResourceLayout(resourceSessionKey({ ...input, taskId: entry.taskId }), { mode: 'hidden' })
                  openWorkspaceSession(entry)
                  void navigate('/')
                  useQuitState.setState({ input: undefined })
                },
              },
            ]
          : []),
        { label: '关闭提示', variant: 'ghost' as const, onClick: () => useQuitState.setState({ input: undefined }) },
      ]
    : []
  useAppToasts(visible ? [{ id: 'pending-input', role: 'status', message: '退出前请处理附件或语音输入。', actions }] : [])
  return null
}
