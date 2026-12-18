import { createSessionDraft } from '../app/session-draft.ts'
import { PluginActivationError, PluginCatalogStatus, PluginResource, PluginSettings } from './plugin-runtime.tsx'
import { usePluginClientState } from './plugin-client-state.ts'
import { useEffect, useState, type ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Input } from '@workspace/ui/components/input'
import type { PluginAction, PluginInspection, PluginManagerView, PluginReceipt, PluginRecord } from '@workspace/shared'
import { useLocalView } from '../app/local-state.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'

const sourceDrafts = createSessionDraft<{ source: string }>()

const application = { unchanged: '尚未应用', applied: '已生效', 'restart-required': '需重启应用', failed: '失败', unknown: '结果未知，请核对磁盘' } as const

export const PluginManagerPanel = (): ReactElement => {
  const clients = usePluginClientState()
  const snapshot = useLocalView((state) => state.snapshot)
  const [view, setView] = useState<PluginManagerView | null>(null)
  const draft = sourceDrafts.useDraft(snapshot, 'source', { source: '' })
  const { source } = draft.value
  const setSource = (source: string): void => draft.change({ source })
  const [logsOpen, setLogsOpen] = useState(false)
  const [inspection, setInspection] = useState<PluginInspection | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const scopeId = snapshot?.scopeId
  const generation = snapshot?.generation
  useEffect(() => {
    if (!scopeId || !generation || !window.harness) return
    let active = true
    const refresh = (): void => {
      void window
        .harness!.getPluginManager({ scopeId, generation })
        .then((value) => {
          if (active) {
            setView(value)
            setReadError(null)
          }
        })
        .catch((error: unknown) => {
          if (active) setReadError(error instanceof Error ? error.message : '无法读取插件')
        })
    }
    const unsubscribe = window.harness.onPluginManagerChanged(refresh)
    const unsubscribeHost = window.harness.onPluginsChanged(refresh)
    refresh()
    return () => {
      active = false
      unsubscribe()
      unsubscribeHost()
    }
  }, [scopeId, generation, attempt])
  const run = async (request: PluginAction): Promise<void> => {
    if (!scopeId || !generation || !window.harness) return
    const operationId = crypto.randomUUID()
    setBusy(operationId)
    setError(null)
    try {
      const receipt = await window.harness.managePlugin({ scopeId, generation, operationId, ...request })
      if (request.action === 'inspect') setInspection(receipt.inspection ?? null)
      if (receipt.error) setError(receipt.error.message)
      setView(await window.harness.getPluginManager({ scopeId, generation }))
      setReadError(null)
    } catch (error: unknown) {
      setError(ipcErrorMessage(error, '插件操作未确认，请查看操作记录后再重试'))
    } finally {
      setBusy(null)
    }
  }
  const activeOperation = view?.operations.filter((row) => row.phase === 'started').at(-1)?.operationId ?? busy
  const disabled = !!activeOperation || !window.harness
  const update = (record: PluginRecord): void => {
    // The source field makes every update target explicit, including a newer local build.
    void run({ action: 'update', pluginId: record.manifest.id, source: source.trim() || record.source })
  }
  return (
    <section aria-label="插件管理" className="settings-section">
      <div>
        <h2 className="text-lg font-medium">插件</h2>
        <p className="text-muted-foreground mt-2 text-sm">插件以应用宿主权限执行，不受工作区沙箱隔离。仅安装你信任的代码。</p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-48 flex-1 flex-col gap-2 text-sm">
          安装来源
          <Input
            aria-label="插件安装来源"
            value={source}
            onChange={(event) => {
              setSource(event.target.value)
              setInspection(null)
            }}
            placeholder="绝对目录或包名@版本"
            disabled={disabled}
          />
        </label>
        <Button
          variant="outline"
          disabled={disabled || !source.trim()}
          onClick={() => {
            void run({ action: 'inspect', source: source.trim() })
          }}
        >
          检查来源
        </Button>
        <Button
          disabled={disabled || !inspection?.compatible}
          onClick={() => {
            if (inspection) void run({ action: 'install', source: inspection.source })
          }}
        >
          安装插件
        </Button>
      </div>
      {inspection ? (
        <p role="status" className="text-sm break-all">
          {inspection.packageName} · {inspection.manifest.version} · ABI {inspection.manifest.abiVersion} · {inspection.manifest.platforms.join(' / ')}
          {inspection.reason ? ` · ${inspection.reason}` : ' · 兼容'}
          <br />
          {inspection.source}
        </p>
      ) : null}
      {activeOperation ? (
        <div className="flex items-center gap-3">
          <p role="status" className="text-sm">
            正在处理插件操作…
          </p>
          <Button
            variant="outline"
            onClick={() => {
              if (scopeId && generation) void window.harness?.cancelPluginOperation({ scopeId, generation, operationId: activeOperation }).catch((error: unknown) => setError(String(error)))
            }}
          >
            取消操作
          </Button>
        </div>
      ) : null}
      <Button
        variant="outline"
        disabled={disabled || !snapshot || clients.loading}
        onClick={(): void => {
          setAttempt((value) => value + 1)
          clients.refresh()
        }}
      >
        刷新插件
      </Button>
      <PluginCatalogStatus />
      {Object.keys(clients.activationErrors)
        .filter((id) => !view?.plugins.some((record) => record.manifest.id === id))
        .map((id) => (
          <PluginActivationError key={id} pluginId={id} />
        ))}
      {error || readError ? (
        <p role="alert" className="text-destructive text-sm break-words">
          {error || readError}
        </p>
      ) : null}
      <div className="flex flex-col gap-4">
        {view?.plugins.map((record) => {
          const active = view.active.find((row) => row.id === record.manifest.id)
          return (
            <article key={record.manifest.id} aria-label={`插件 ${record.manifest.id}`} className="rounded-lg border p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="font-medium">
                    {record.manifest.id} <span className="text-muted-foreground text-sm">{record.manifest.version}</span>
                  </h3>
                  <p className="text-muted-foreground mt-1 text-sm">
                    {record.enabled ? '已保存启用' : '已保存停用'} · {active ? `运行中 ${active.version}` : '未运行'}
                    {view.restartRequired.includes(record.manifest.id) || (active && (!record.enabled || active.version !== record.manifest.version)) ? ' · 需重启' : ''}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    disabled={disabled}
                    onClick={() => {
                      void run({ action: record.enabled ? 'disable' : 'enable', pluginId: record.manifest.id })
                    }}
                  >
                    {record.enabled ? '停用' : '启用'}
                  </Button>
                  <Button variant="outline" disabled={disabled} onClick={() => update(record)}>
                    更新
                  </Button>
                  <Button
                    variant="outline"
                    disabled={disabled}
                    onClick={() => {
                      void run({ action: 'remove', pluginId: record.manifest.id })
                    }}
                  >
                    移除
                  </Button>
                </div>
              </div>
              <p className="text-muted-foreground mt-3 text-xs break-all">{record.source}</p>
              {active ? (
                <div className="mt-4 flex flex-col gap-3">
                  <PluginSettings pluginId={record.manifest.id} />
                  {active.resources.map((id) => (
                    <ResourcePreview key={id} pluginId={record.manifest.id} id={id} />
                  ))}
                </div>
              ) : null}
              {record.reason ? (
                <p role="alert" className="mt-2 text-sm">
                  {record.reason}
                </p>
              ) : null}
              {record.pendingBuilds.length ? (
                <div className="mt-3 flex flex-col items-start gap-2">
                  <p className="text-sm break-all">等待安装脚本许可：{record.pendingBuilds.join(', ')}</p>
                  {record.pendingBuilds.map((build) => (
                    <Button
                      key={build}
                      aria-label={`批准构建 ${build}`}
                      title={build}
                      variant="outline"
                      className="h-auto max-w-full justify-start py-2 text-left wrap-anywhere whitespace-normal"
                      disabled={disabled}
                      onClick={() => {
                        void run({ action: 'approve-builds', pluginId: record.manifest.id, builds: [build] })
                      }}
                    >
                      批准构建 {build.match(/^(@[^/]+\/[^@]+|[^@]+)@/)?.[1] ?? build}
                    </Button>
                  ))}
                </div>
              ) : null}
            </article>
          )
        })}
        {view && !view.plugins.length ? <p className="text-muted-foreground text-sm">尚未安装外部插件。</p> : null}
        {view ? <p className="text-muted-foreground text-xs">受保护模块：{view.protectedIds.join('、')}</p> : null}
      </div>
      <details onToggle={(event) => setLogsOpen(event.currentTarget.open)}>
        <summary className="cursor-pointer text-sm font-medium">操作记录与日志</summary>
        <div className="mt-3 flex flex-col gap-3">
          {logsOpen &&
            view?.operations
              .slice()
              .reverse()
              .map((receipt: PluginReceipt) => (
                <article key={receipt.operationId} className="rounded-md border p-3 text-sm">
                  <p>
                    {receipt.request.action} · {receipt.phase} · {receipt.stage} · {application[receipt.application]} · {receipt.changed ? '有变更' : '无变更'}
                  </p>
                  <p className="text-muted-foreground mt-1 text-xs break-all">{receipt.operationId}</p>
                  {receipt.error ? (
                    <p className="mt-2 break-words">
                      {receipt.error.code}: {receipt.error.message}
                    </p>
                  ) : null}
                  {receipt.packageResult ? (
                    <pre className="mt-2 max-h-56 overflow-auto text-xs whitespace-pre-wrap">
                      {receipt.packageResult.output || `进程 ${receipt.packageResult.status} · exit ${receipt.packageResult.exitCode}`}
                      {receipt.packageResult.truncated ? '\n（日志已截断）' : ''}
                    </pre>
                  ) : null}
                  {receipt.phase === 'settled' && receipt.error ? (
                    <Button
                      className="mt-2"
                      variant="outline"
                      disabled={disabled}
                      onClick={() => {
                        void run(receipt.stage === 'activate' && receipt.inspection ? { action: 'enable', pluginId: receipt.inspection.manifest.id } : receipt.request)
                      }}
                    >
                      重试
                    </Button>
                  ) : null}
                </article>
              ))}
        </div>
      </details>
    </section>
  )
}

const ResourcePreview = ({ pluginId, id }: { pluginId: string; id: string }): ReactElement => {
  const scope = useLocalView((state) => state.snapshot)
  const [value, setValue] = useState<unknown>(undefined)
  const [error, setError] = useState('')
  return (
    <div>
      <Button
        variant="outline"
        onClick={() => {
          setError('')
          if (scope)
            void window
              .harness!.readPluginSlot({ scopeId: scope.scopeId, generation: scope.generation, pluginId, slot: 'resources', id })
              .then((value): void => {
                setValue(value)
                setError('')
              })
              .catch((error: unknown) => setError(String(error)))
        }}
      >
        查看资源 {id}
      </Button>
      {value !== undefined ? (
        <div className="mt-3">
          <PluginResource pluginId={pluginId} id={id} value={value} />
        </div>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  )
}
