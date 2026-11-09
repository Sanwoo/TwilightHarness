import { NativeSettings } from '../native/native-settings.tsx'
import { McpSettingsPanel } from '../settings/mcp-settings.tsx'
import { PluginManagerPanel } from '../plugins/plugin-manager.tsx'
import { usePanelState } from '../app/use-panel-state.ts'
import { useEffect, type ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import type { Preferences, RuntimeStatus } from '@workspace/contracts'

import { savePreferences, usePreferences, usePreferencesReady } from '../settings/preferences.ts'
import { LocalResourcesSettings } from '../settings/local-resources.tsx'
import { WebSettingsPanel } from '../settings/web-settings.tsx'
import { ModelSettings } from '../settings/model-settings.tsx'
import { RuntimeResourcesPanel } from '../resources/runtime-resources.tsx'
import { SpeechSettings } from '../speech/speech-settings.tsx'
import { SandboxPanel } from '../resources/process-status.tsx'
import { useLocalView } from '../app/local-state.ts'
import { useProfileView } from '../app/profile-state.ts'
import { useSearchParams } from 'react-router'
import { SidebarTrigger } from '@workspace/ui/components/sidebar'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@workspace/ui/components/tabs'
import { Checkbox } from '@workspace/ui/components/checkbox'

interface SettingsPageState {
  saving: boolean
  preferenceError: string | null
  status: RuntimeStatus | null
  error: string | null
}

const phaseLabels = { starting: '正在启动', ready: '已就绪', failed: '发生错误', stopping: '正在退出' } as const

/** Render the offline desktop shell and its fixed Runtime health probe. */
export const SettingsPage = (): ReactElement => {
  const [params, setParams] = useSearchParams()
  const tab = ['native', 'resources', 'models', 'web', 'mcp', 'plugins', 'general'].includes(params.get('tab') ?? '') ? params.get('tab')! : 'resources'
  const local = useLocalView((state) => state.snapshot)
  const profile = useProfileView((state) => state.profile)
  const preferences = usePreferences()
  const hydrated = usePreferencesReady()
  const [{ saving, preferenceError, status, error }, setPanel] = usePanelState((): SettingsPageState => ({
    saving: false,
    preferenceError: null,
    status: null,
    error: null,
  }))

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

  /** Subscribe once to the limited bridge and release it on unmount. */
  useEffect((): (() => void) | undefined => {
    const bridge = window.harness
    if (!bridge) return
    let active = true
    const unsubscribe = bridge.onStatus((value: SettingsPageState['status']): void => setPanel({ status: value }))
    /** Ignore an initial response after this component has unmounted. */
    void bridge
      .getStatus()
      .then((value: RuntimeStatus): void => {
        if (active) setPanel({ status: value })
      })
      .catch((): void => {
        if (active) setPanel({ error: '无法连接桌面 Runtime。' })
      })
    return (): void => {
      active = false
      unsubscribe()
    }
  }, [setPanel])

  /** Request the predefined local probe and surface a failed IPC request. */
  const startProbe = async (): Promise<void> => {
    setPanel({ error: null })
    try {
      await window.harness?.startProbe()
    } catch {
      setPanel({ error: '无法启动探针，请检查 Runtime 状态。' })
    }
  }

  return (
    <div className="settings-page">
      <header className="workspace-toolbar">
        <SidebarTrigger />
        <h1 className="text-sm font-medium">本机设置</h1>
      </header>
      <div className="settings-content">
        <header className="flex flex-col gap-3">
          <h2 className="text-2xl font-semibold tracking-tight">本机 Profile · {profile?.id}</h2>
          <p className="text-muted-foreground max-w-2xl leading-relaxed">管理此 Profile 的资源、模型与偏好。</p>
        </header>
        <Tabs
          value={tab}
          onValueChange={(value: string): void => {
            void setParams({ tab: value }, { replace: true })
          }}
          className="gap-6"
        >
          <TabsList variant="line" className="settings-tabs">
            <TabsTrigger value="native">应用权限</TabsTrigger>
            <TabsTrigger value="resources">本地资源</TabsTrigger>
            <TabsTrigger value="models">模型接口</TabsTrigger>
            <TabsTrigger value="web">网页检索</TabsTrigger>
            <TabsTrigger value="mcp">MCP 服务</TabsTrigger>
            <TabsTrigger value="plugins">插件</TabsTrigger>
            <TabsTrigger value="general">通用偏好</TabsTrigger>
          </TabsList>
          <TabsContent value="native">
            <NativeSettings />
          </TabsContent>
          <TabsContent value="resources" className="flex flex-col gap-6">
            <RuntimeResourcesPanel />
            <SpeechSettings />
            <SandboxPanel />
            <LocalResourcesSettings />
          </TabsContent>
          <TabsContent value="models">{local ? <ModelSettings key={local.scopeId} snapshot={local} busy={false} /> : <p>正在读取模型配置…</p>}</TabsContent>
          <TabsContent value="web">{local ? <WebSettingsPanel key={local.scopeId} scopeId={local.scopeId} generation={local.generation} /> : <p>正在读取搜索配置…</p>}</TabsContent>
          <TabsContent value="mcp">{local ? <McpSettingsPanel key={local.scopeId} scopeId={local.scopeId} generation={local.generation} /> : <p>正在读取 MCP 配置…</p>}</TabsContent>
          <TabsContent value="plugins">
            <PluginManagerPanel />
          </TabsContent>
          <TabsContent value="general" className="flex flex-col gap-6">
            <section aria-label="Runtime 状态" className="settings-section">
              <div className="flex items-center justify-between gap-4">
                <h2 className="text-lg font-medium">Runtime</h2>
                <span role="status" className="text-muted-foreground text-sm">
                  {status ? phaseLabels[status.phase] : window.harness ? '正在连接' : '浏览器预览'}
                </span>
              </div>
              <dl className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <dt className="text-muted-foreground">本地探针完成次数</dt>
                  <dd className="mt-1 text-xl">{status?.completedProbes ?? '—'}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">当前任务</dt>
                  <dd className="mt-1">{status?.probeRunning ? '探针运行中' : '空闲'}</dd>
                </div>
              </dl>
              <Button onClick={startProbe} disabled={status?.phase !== 'ready' || status.probeRunning}>
                {status?.probeRunning ? '正在保存检查点…' : '运行离线探针'}
              </Button>
              <p className="text-muted-foreground text-sm">探针约需 2 秒，可在运行时最小化或关闭窗口。通过托盘或 Dock 可重新打开；选择“退出”才会停止 Runtime。</p>
              {error || status?.error ? (
                <p role="alert" className="text-destructive text-sm">
                  {error ?? status?.error}
                </p>
              ) : null}
            </section>
            <section aria-label="界面偏好" data-hydrated={hydrated} data-saving={saving} className="settings-section">
              <h2 className="text-lg font-medium">界面偏好</h2>
              <label className="flex items-center gap-3 text-sm">
                <Checkbox
                  id="compact-preference"
                  checked={preferences.density === 'compact'}
                  disabled={!window.harness || !hydrated || saving}
                  onCheckedChange={(checked): void => {
                    void updatePreferences({ ...preferences, density: checked === true ? 'compact' : 'comfortable' })
                  }}
                />
                紧凑布局
              </label>
              <label className="flex items-center gap-3 text-sm">
                <Checkbox
                  id="details-preference"
                  checked={preferences.showRuntimeDetails}
                  disabled={!window.harness || !hydrated || saving}
                  onCheckedChange={(checked): void => {
                    void updatePreferences({ ...preferences, showRuntimeDetails: checked === true })
                  }}
                />
                显示运行环境
              </label>
              {preferences.showRuntimeDetails && status?.versions ? (
                <p className="text-muted-foreground text-xs">
                  Electron {status.versions.electron} · Node {status.versions.node} · Pi {status.versions.pi}
                </p>
              ) : null}
              <p role="status" className="text-muted-foreground text-sm">
                {!window.harness ? '偏好设置在桌面应用中可用' : !hydrated ? '读取本地工作区后可编辑偏好' : saving ? '正在保存…' : '偏好已载入，修改后自动保存'}
              </p>
              {preferenceError ? (
                <p role="alert" className="text-destructive text-sm">
                  {preferenceError}
                </p>
              ) : null}
            </section>
          </TabsContent>
        </Tabs>
        <footer className="text-muted-foreground text-xs">切换 Profile：退出应用后，使用 --profile=&lt;名称&gt; 启动。</footer>
      </div>
    </div>
  )
}
