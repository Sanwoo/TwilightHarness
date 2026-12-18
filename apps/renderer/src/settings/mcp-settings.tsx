import type { LocalScopeInput, McpResourceRequest, McpServer, McpSettings } from '@workspace/shared'
import { McpServerSchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { Textarea } from '@workspace/ui/components/textarea'
import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useMergeState } from '../hooks/use-merge-state.ts'
import { useVisiblePolling } from '../hooks/use-visible-polling.ts'
import { createSessionDraft } from '../app/session-draft.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { DraftConflict } from '../app/draft-conflict.tsx'

const mcpSelection = createSessionDraft<{ name: string | null }>()
const mcpDrafts = createSessionDraft<{ revision: number; config: McpServer; args: string; bindings: string; secretRef: string; secret: string; memory: boolean; uri: string }>()

const emptyServer = (): McpServer => ({ serverName: '', transport: 'stdio', command: '', args: [], env: {}, enabled: false })
const phases = { disabled: '已停用', connecting: '连接中', connected: '已连接', reconnecting: '等待重连', failed: '连接失败', closing: '关闭中' }

/** Configuration is edited locally; only confirmed main-process state drives connection diagnostics. */
export const McpSettingsPanel = ({ scopeId, generation }: LocalScopeInput): ReactElement => {
  const [{ busy, error, notice }, update] = useMergeState(() => ({ busy: false, error: '', notice: '' }))
  const [saved, setSaved] = useState<McpSettings | null>(null)
  const [readError, setReadError] = useState('')
  const selection = mcpSelection.useDraft({ scopeId, generation }, 'server', { name: null })
  const editing = selection.value.name
  const initial = saved?.servers.find((server) => server.serverName === editing) ?? emptyServer()
  const draft = mcpDrafts.useDraft({ scopeId, generation }, JSON.stringify(editing), {
    revision: saved?.revision ?? 0,
    config: initial,
    args: initial.transport === 'stdio' ? initial.args.join('\n') : '',
    bindings: JSON.stringify(initial.transport === 'stdio' ? initial.env : initial.headers, null, 2),
    secretRef: '',
    secret: '',
    memory: false,
    uri: '',
  })
  const { config, args, bindings, secretRef, secret, memory, uri } = draft.value
  const conflict = draft.edited && !!saved && draft.value.revision !== saved.revision
  const setConfig = (config: McpServer): void => draft.change({ config })
  const setArgs = (args: string): void => draft.change({ args })
  const setBindings = (bindings: string): void => draft.change({ bindings })
  const setSecretRef = (secretRef: string): void => draft.change({ secretRef })
  const setSecret = (secret: string): void => draft.change({ secret })
  const setMemory = (memory: boolean): void => draft.change({ memory })
  const setUri = (uri: string): void => draft.change({ uri })
  const [resource, setResource] = useState({ key: '', value: '' })
  const [resourceError, setResourceError] = useState({ key: '', message: '' })
  const [readingKey, setReadingKey] = useState<string | null>(null)
  const requestId = useRef<{ key: string; id: string } | null>(null)
  const readKey = JSON.stringify([scopeId, generation, editing])
  const reading = readingKey === readKey
  const scope = { scopeId, generation }
  useVisiblePolling(
    JSON.stringify([scopeId, generation]),
    1000,
    () => window.harness!.getMcpSettings({ scopeId, generation }),
    (value): void => {
      setSaved(value)
      setReadError('')
    },
    () => setReadError('MCP 设置读取失败，正在重试。'),
  )
  useEffect(
    () => () => {
      const pending = requestId.current
      requestId.current = null
      if (pending) void window.harness!.cancelMcpResource({ scopeId, generation, requestId: pending.id }).catch(() => {})
    },
    [scopeId, generation, editing],
  )
  const edit = (server?: McpServer): void => {
    const pending = requestId.current
    requestId.current = null
    if (pending) void window.harness!.cancelMcpResource({ scopeId, generation, requestId: pending.id }).catch(() => {})
    setReadingKey(null)
    selection.change({ name: server?.serverName ?? null })
    update({ error: '', notice: '' })
    setResource({ key: '', value: '' })
  }
  const save = async (servers: McpServer[], secrets: Record<string, string | null> = {}, expectedRevision = saved?.revision ?? 0): Promise<boolean> => {
    if (!saved) return false
    update({ busy: true, error: '', notice: '' })
    try {
      const result = await window.harness!.saveMcpSettings({ ...scope, expectedRevision, servers, secrets, persistence: memory || !saved.protectedStorage ? 'memory' : 'protected' })
      setSaved(result)
      update({ notice: 'MCP 设置已保存。' })
      return true
    } catch (error: unknown) {
      update({ error: ipcErrorMessage(error, 'MCP 设置未保存。') })
      return false
    } finally {
      update({ busy: false })
    }
  }
  const submit = async (): Promise<void> => {
    if (!saved || conflict) return
    try {
      const next = parseDto(
        McpServerSchema,
        config.transport === 'stdio' ? { ...config, args: args ? args.split('\n') : [], env: JSON.parse(bindings) as unknown } : { ...config, headers: JSON.parse(bindings) as unknown },
      )
      if (saved.servers.some((server) => server.serverName === next.serverName && server.serverName !== editing)) throw new Error('serverName 必须唯一。')
      if (secret && !/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(secretRef)) throw new Error('请填写有效的秘密引用名称。')
      if (await save([...saved.servers.filter((server) => server.serverName !== editing), next], secret ? { [secretRef]: secret } : {}, draft.value.revision)) {
        draft.reset(draft.value)
        selection.reset(selection.value)
      }
    } catch (error: unknown) {
      update({ error: ipcErrorMessage(error, '请检查 MCP 配置。') })
    }
  }
  const read = async (method: McpResourceRequest['method']): Promise<void> => {
    if (!editing || reading) return
    const id = crypto.randomUUID()
    requestId.current = { key: readKey, id }
    const current = (): boolean => requestId.current?.id === id && requestId.current.key === readKey
    setReadingKey(readKey)
    setResourceError({ key: readKey, message: '' })
    setResource({ key: readKey, value: '' })
    try {
      const request: McpResourceRequest = method === 'resources/read' ? { method, serverName: editing, uri } : { method, serverName: editing }
      const result = await window.harness!.requestMcpResource({ ...scope, requestId: id, request })
      if (current()) setResource({ key: readKey, value: JSON.stringify(result, null, 2) })
    } catch (error: unknown) {
      if (current()) setResourceError({ key: readKey, message: ipcErrorMessage(error, '资源读取失败。') })
    } finally {
      if (current()) {
        requestId.current = null
        setReadingKey(null)
      }
    }
  }
  return (
    <section aria-label="MCP 服务设置" className="settings-section">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-medium">MCP 服务</h2>
        <Button variant="outline" onClick={() => edit()}>
          新增服务
        </Button>
      </div>
      <p className="text-muted-foreground text-sm">仅连接你信任的服务。stdio 进程以本机应用权限运行；外部调用沿用会话的操作审批。</p>
      {!saved?.servers.length ? (
        <p className="text-muted-foreground text-sm">尚未配置服务，默认不建立连接。</p>
      ) : (
        saved.servers.map((server) => {
          const state = saved.connections.find((connection) => connection.serverName === server.serverName)
          return (
            <div key={server.serverName} className="rounded-md border p-3">
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="ghost" onClick={() => edit(server)}>
                  {server.serverName}
                </Button>
                <span role="status" className="text-sm">
                  {state ? phases[state.phase] : '已停用'} · {state?.tools.length ?? 0} 个工具{state?.attempt ? ` · 重连 ${state.attempt}/10` : ''}
                </span>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    void save(saved.servers.map((row) => (row.serverName === server.serverName ? { ...row, enabled: !row.enabled } : row)))
                  }}
                >
                  {server.enabled ? '停用' : '启用'}
                </Button>
                <Button
                  variant="outline"
                  disabled={busy || !server.enabled}
                  onClick={() => {
                    update({ error: '' })
                    void window
                      .harness!.reconnectMcp({ ...scope, serverName: server.serverName })
                      .then(setSaved)
                      .catch(() => update({ error: '重连未完成。' }))
                  }}
                >
                  重连
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    void save(saved.servers.filter((row) => row.serverName !== server.serverName))
                    if (editing === server.serverName) edit()
                  }}
                >
                  移除
                </Button>
              </div>
              {state?.diagnostic ? (
                <p role="status" className="text-destructive mt-2 text-sm">
                  {state.diagnostic}
                </p>
              ) : null}
              {state?.tools.length ? (
                <details className="mt-2 text-sm">
                  <summary>已发现工具</summary>
                  <ul className="mt-2 flex flex-col gap-1">
                    {state.tools.map((tool) => (
                      <li key={tool.name}>
                        <code>{tool.name}</code> · {tool.wireName}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </div>
          )
        })
      )}
      {conflict ? <DraftConflict disabled={busy} reload={() => draft.reset()} rebase={() => draft.change({ revision: saved!.revision })} /> : null}
      <form
        className="flex min-w-0 flex-col gap-6 border-t pt-6"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <h3 className="font-medium">{editing ? `编辑 ${editing}` : '新增服务'}</h3>
        <Field>
          <FieldLabel htmlFor="mcp-name">服务名称</FieldLabel>
          <Input id="mcp-name" required maxLength={80} value={config.serverName} disabled={busy} onChange={(event) => setConfig({ ...config, serverName: event.target.value })} />
        </Field>
        <Field>
          <FieldLabel htmlFor="mcp-transport">传输方式</FieldLabel>
          <Select
            value={config.transport}
            onValueChange={(value) => {
              setConfig(
                value === 'stdio'
                  ? { ...emptyServer(), serverName: config.serverName, enabled: config.enabled }
                  : { serverName: config.serverName, enabled: config.enabled, transport: 'streamable-http', url: '', headers: {} },
              )
              setBindings('{}')
            }}
          >
            <SelectTrigger id="mcp-transport">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="stdio">stdio</SelectItem>
                <SelectItem value="streamable-http">Streamable HTTP</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        {config.transport === 'stdio' ? (
          <>
            <Field>
              <FieldLabel htmlFor="mcp-command">启动命令</FieldLabel>
              <Input id="mcp-command" required value={config.command} disabled={busy} onChange={(event) => setConfig({ ...config, command: event.target.value })} />
            </Field>
            <Field>
              <FieldLabel htmlFor="mcp-args">启动参数（每行一个）</FieldLabel>
              <Textarea id="mcp-args" value={args} disabled={busy} onChange={(event) => setArgs(event.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="mcp-cwd">工作目录</FieldLabel>
              <Input
                id="mcp-cwd"
                value={config.cwd ?? ''}
                placeholder="默认使用本机用户目录"
                disabled={busy}
                onChange={(event) => {
                  setConfig({ ...config, cwd: event.target.value || undefined })
                }}
              />
            </Field>
          </>
        ) : (
          <Field>
            <FieldLabel htmlFor="mcp-url">服务 URL</FieldLabel>
            <Input id="mcp-url" type="url" required value={config.url} disabled={busy} onChange={(event) => setConfig({ ...config, url: event.target.value })} />
          </Field>
        )}
        <Field>
          <FieldLabel htmlFor="mcp-bindings">{config.transport === 'stdio' ? 'Env' : 'Headers'}（JSON）</FieldLabel>
          <Textarea id="mcp-bindings" value={bindings} disabled={busy} className="font-mono text-xs" onChange={(event) => setBindings(event.target.value)} />
          <FieldDescription>{'值使用 {"value":"普通值"} 或 {"secretRef":"引用名称"}；凭据必须使用引用。'}</FieldDescription>
        </Field>
        <FieldGroup className="grid gap-x-4 gap-y-6 @min-[480px]/settings-panel:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="mcp-secret-ref">秘密引用名称</FieldLabel>
            <Input id="mcp-secret-ref" value={secretRef} disabled={busy} onChange={(event) => setSecretRef(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor="mcp-secret">秘密值</FieldLabel>
            <Input id="mcp-secret" type="password" autoComplete="off" value={secret} disabled={busy} onChange={(event) => setSecret(event.target.value)} />
          </Field>
        </FieldGroup>
        <p className="text-muted-foreground text-xs">已保存引用：{saved?.secretRefs.join('、') || '无'}。留空保留；秘密值不会回传到界面。</p>
        <div className="flex flex-wrap items-center gap-3">
          <Checkbox id="mcp-memory" checked={memory || !saved?.protectedStorage} disabled={!saved?.protectedStorage || busy} onCheckedChange={(checked) => setMemory(checked === true)} />
          <label htmlFor="mcp-memory" className="text-sm">
            新凭据仅本次会话使用
          </label>
          <Button
            type="button"
            variant="outline"
            disabled={busy || !saved?.secretRefs.includes(secretRef)}
            onClick={() => {
              if (saved) void save(saved.servers, { [secretRef]: null })
            }}
          >
            撤销所选秘密
          </Button>
        </div>
        <div className="flex items-center gap-3">
          <Checkbox id="mcp-enabled" checked={config.enabled} disabled={busy} onCheckedChange={(checked) => setConfig({ ...config, enabled: checked === true })} />
          <label htmlFor="mcp-enabled" className="text-sm">
            保存后启用服务
          </label>
        </div>
        <Button type="submit" disabled={busy || !saved || conflict}>
          {busy ? '正在保存并关闭旧连接…' : '保存服务'}
        </Button>
      </form>
      {editing ? (
        <div className="grid gap-3 border-t pt-4">
          <h3 className="font-medium">共享资源 · {editing}</h3>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={reading}
              onClick={() => {
                void read('resources/list')
              }}
            >
              发现资源
            </Button>
            <Button
              variant="outline"
              disabled={reading}
              onClick={() => {
                void read('resources/templates/list')
              }}
            >
              资源模板
            </Button>
          </div>
          <Field>
            <FieldLabel htmlFor="mcp-uri">资源 URI</FieldLabel>
            <Input id="mcp-uri" value={uri} onChange={(event) => setUri(event.target.value)} />
          </Field>
          <div className="flex gap-2">
            <Button
              disabled={reading || !uri}
              onClick={() => {
                void read('resources/read')
              }}
            >
              读取资源
            </Button>
            {reading ? (
              <Button
                variant="outline"
                onClick={() => {
                  if (requestId.current) void window.harness!.cancelMcpResource({ ...scope, requestId: requestId.current.id })
                }}
              >
                取消读取
              </Button>
            ) : null}
          </div>
          {resource.key === readKey && resource.value ? (
            <pre aria-label="MCP 资源结果" className="bg-muted max-h-80 overflow-auto rounded-md p-3 text-xs break-all whitespace-pre-wrap">
              {resource.value}
            </pre>
          ) : null}
        </div>
      ) : null}
      {notice ? (
        <p role="status" className="text-sm">
          {notice}
        </p>
      ) : null}
      {readError ? (
        <Alert variant="destructive">
          <AlertDescription>{readError}</AlertDescription>
        </Alert>
      ) : null}
      {resourceError.key === readKey && resourceError.message ? (
        <Alert variant="destructive">
          <AlertDescription>{resourceError.message}</AlertDescription>
        </Alert>
      ) : null}
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </section>
  )
}
