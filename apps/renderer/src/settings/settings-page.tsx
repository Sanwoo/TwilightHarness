import type { Preferences, RuntimeStatus } from '@workspace/shared/shell'

import { Button } from '@workspace/ui/components/button'
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { useMergeState } from '../hooks/use-merge-state.ts'
import { PluginManagerPanel } from '../plugins/plugin-manager.tsx'
import { McpSettingsPanel } from './mcp-settings.tsx'
import { NativeSettings } from './native-settings.tsx'

import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { SidebarTrigger } from '@workspace/ui/components/sidebar'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@workspace/ui/components/tabs'
import { useMediaQuery } from '@workspace/ui/hooks/use-media-query'
import { useSearchParams } from 'react-router'
import { refreshLocalView, useLocalView } from '../app/local-state.ts'
import { useProfileView } from '../app/profile-state.ts'
import { RuntimeResourcesPanel } from '../workbench/resources/runtime-resources.tsx'
import { LocalResourcesSettings } from './local-resources.tsx'
import { ModelSettings } from './model-settings.tsx'
import { savePreferences, usePreferences, usePreferencesReady } from './preferences.ts'
import { SandboxPanel } from './sandbox-settings.tsx'
import { ContentBoundary, lazyContent } from '../app/content-boundary.tsx'
const SpeechSettings = lazyContent(async () => ({ default: (await import('./speech-settings.tsx')).SpeechSettings }), '语音设置')
import { WebSettingsPanel } from './web-settings.tsx'

interface SettingsPageState {
  saving: boolean
  preferenceError: string | null
  status: RuntimeStatus | null
  error: string | null
  readError: string | null
}

const categories = [
  { id: 'native', title: '应用权限' },
  { id: 'resources', title: '本地资源' },
  { id: 'models', title: '模型接口' },
  { id: 'web', title: '网页检索' },
  { id: 'mcp', title: 'MCP 服务' },
  { id: 'plugins', title: '插件' },
  { id: 'general', title: '通用偏好' },
] as const

const phaseLabels = { starting: '正在启动', ready: '已就绪', failed: '发生错误', stopping: '正在退出' } as const

/** Render the offline desktop shell and its fixed Runtime health probe. */
export const SettingsPage = (): ReactElement => {
  const [params, setParams] = useSearchParams()
  const tab = categories.find((category) => category.id === params.get('tab'))?.id ?? 'resources'
  const local = useLocalView((state) => state.snapshot)
  const localError = useLocalView((state) => state.error)
  const profile = useProfileView((state) => state.profile)
  const preferences = usePreferences()
  const hydrated = usePreferencesReady()
  const vertical = useMediaQuery('(min-width: 1100px)')
  const navigation = useRef<HTMLDivElement>(null)
  const [{ saving, preferenceError, status, error, readError }, setPanel] = useMergeState((): SettingsPageState => ({
    saving: false,
    preferenceError: null,
    status: null,
    error: null,
    readError: null,
  }))

  useLayoutEffect((): (() => void) | undefined => {
    const list = navigation.current
    if (!list) return
    const reveal = (): void => list.querySelector<HTMLElement>('[data-state="active"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(list)
    return (): void => observer.disconnect()
  }, [tab, vertical])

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
    if (!bridge || tab !== 'general') return
    let active = true
    let pushed = false
    const unsubscribe = bridge.onStatus((value: SettingsPageState['status']): void => {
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

  /** Request the predefined local probe and surface a failed IPC request. */
  const startProbe = async (): Promise<void> => {
    setPanel({ error: null })
    try {
      await window.harness?.startProbe()
    } catch {
      setPanel({ error: '无法启动探针，请检查 Runtime 状态。' })
    }
  }

  const waiting = !window.harness ? (
    <p>在桌面应用中打开本机设置。</p>
  ) : localError ? (
    <p role="alert">
      {localError}
      <Button variant="link" onClick={() => void refreshLocalView()}>
        重试读取工作区
      </Button>
    </p>
  ) : (
    <p role="status">正在读取工作区…</p>
  )
  return (
    <div className="settings-page">
      <header className="workspace-toolbar">
        <SidebarTrigger />
        <h1 className="text-sm font-medium">本机设置</h1>
      </header>
      <div className="settings-content">
        {profile ? (
          <header className="settings-heading">
            <p className="settings-profile">
              Profile <code>{profile.id}</code>
            </p>
          </header>
        ) : null}
        <Tabs
          key={JSON.stringify([local?.scopeId, local?.generation])}
          value={tab}
          orientation={vertical ? 'vertical' : 'horizontal'}
          onValueChange={(value: string): void => {
            void setParams({ tab: value }, { replace: true })
          }}
          className="settings-layout"
        >
          <TabsList ref={navigation} variant={vertical ? 'pill' : 'line'} className="settings-tabs" aria-label="设置分类">
            {categories.map(({ id, title }) => (
              <TabsTrigger key={id} value={id}>
                {title}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="native">
            <ContentBoundary>
              <NativeSettings />
            </ContentBoundary>
          </TabsContent>
          <TabsContent value="resources" className="flex flex-col gap-6">
            <ContentBoundary>
              <LocalResourcesSettings />
              <SpeechSettings />
              <AdvancedRuntimeSettings />
            </ContentBoundary>
          </TabsContent>
          <TabsContent value="models">
            <ContentBoundary>{local ? <ModelSettings key={local.scopeId} snapshot={local} busy={false} /> : waiting}</ContentBoundary>
          </TabsContent>
          <TabsContent value="web">
            <ContentBoundary>{local ? <WebSettingsPanel key={local.scopeId} scopeId={local.scopeId} generation={local.generation} /> : waiting}</ContentBoundary>
          </TabsContent>
          <TabsContent value="mcp">
            <ContentBoundary>{local ? <McpSettingsPanel key={local.scopeId} scopeId={local.scopeId} generation={local.generation} /> : waiting}</ContentBoundary>
          </TabsContent>
          <TabsContent value="plugins">
            <ContentBoundary>
              <PluginManagerPanel />
            </ContentBoundary>
          </TabsContent>
          <TabsContent value="general" className="flex flex-col gap-6">
            <ContentBoundary>
              <section aria-label="界面偏好" data-hydrated={hydrated} data-saving={saving} className="settings-section">
                <h2 className="text-lg font-medium">界面偏好</h2>
                <FieldGroup className="settings-preferences gap-4">
                  <Field>
                    <FieldLabel htmlFor="theme-preference">外观</FieldLabel>
                    <Select
                      value={preferences.theme ?? 'system'}
                      disabled={!window.harness || !hydrated || saving}
                      onValueChange={(theme): void => {
                        if (theme === 'light' || theme === 'dark' || theme === 'system') void updatePreferences({ ...preferences, theme })
                      }}
                    >
                      <SelectTrigger id="theme-preference" aria-label="主题">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="light">日间</SelectItem>
                          <SelectItem value="dark">夜间</SelectItem>
                          <SelectItem value="system">跟随系统</SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field orientation="horizontal">
                    <Checkbox
                      id="compact-preference"
                      checked={preferences.density === 'compact'}
                      disabled={!window.harness || !hydrated || saving}
                      onCheckedChange={(checked): void => {
                        void updatePreferences({ ...preferences, density: checked === true ? 'compact' : 'comfortable' })
                      }}
                    />
                    <FieldLabel htmlFor="compact-preference">紧凑布局</FieldLabel>
                  </Field>
                  <Field orientation="horizontal">
                    <Checkbox
                      id="details-preference"
                      checked={preferences.showRuntimeDetails}
                      disabled={!window.harness || !hydrated || saving}
                      onCheckedChange={(checked): void => {
                        void updatePreferences({ ...preferences, showRuntimeDetails: checked === true })
                      }}
                    />
                    <FieldLabel htmlFor="details-preference">显示运行环境</FieldLabel>
                  </Field>
                </FieldGroup>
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
              <details className="settings-section">
                <summary className="cursor-pointer font-medium">Runtime 探针与诊断</summary>
                <section aria-label="Runtime 状态" className="settings-section">
                  <div className="flex items-center justify-between gap-4">
                    <h2 className="text-lg font-medium">Runtime</h2>
                    <span role="status" className="text-muted-foreground text-sm">
                      {status ? phaseLabels[status.phase] : window.harness ? '正在连接' : '浏览器预览'}
                    </span>
                  </div>
                  <dl className="settings-metrics">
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
                  {error || readError || status?.error ? (
                    <p role="alert" className="text-destructive text-sm">
                      {error ?? readError ?? status?.error}
                    </p>
                  ) : null}
                </section>
                <p className="text-muted-foreground text-xs">
                  切换 Profile：退出应用后，使用 <code>--profile=&lt;名称&gt;</code> 启动。
                </p>
              </details>
            </ContentBoundary>
          </TabsContent>
        </Tabs>
      </div>
    </div>
  )
}

/** Retain initialized panels while collapsed; leaving the tab discards this visit's state. */
const AdvancedRuntimeSettings = (): ReactElement => {
  const [opened, setOpened] = useState(false)
  return (
    <details
      className="settings-section"
      onToggle={(event): void => {
        if (event.currentTarget.open) setOpened(true)
      }}
    >
      <summary className="cursor-pointer font-medium">高级：运行环境与沙箱</summary>
      {opened ? (
        <div className="mt-4 grid gap-6">
          <RuntimeResourcesPanel />
          <SandboxPanel />
        </div>
      ) : null}
    </details>
  )
}
