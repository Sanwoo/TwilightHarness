/** Draft, polling, resource-read and mutation state for the MCP settings panel. */

import type { LocalScopeInput } from '@workspace/shared/shell'
import { type McpResourceRequest, type McpServer, type McpSettings, McpServerSchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import { useMergeState } from '../hooks/use-merge-state.ts'
import { useVisiblePolling } from '../hooks/use-visible-polling.ts'
import { createSessionDraft } from '../app/session-draft.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { desktopClient } from '../app/clients/settings.ts'

const mcpSelection = createSessionDraft<{ name: string | null }>()
const mcpDrafts = createSessionDraft<{ revision: number; config: McpServer; args: string; bindings: string; secretRef: string; secret: string; memory: boolean; uri: string }>()

interface McpPanelState {
  busy: boolean
  error: string
  notice: string
}
type PanelUpdate = (update: Partial<McpPanelState> | ((state: McpPanelState) => Partial<McpPanelState>)) => void
type McpSelection = ReturnType<typeof mcpSelection.useDraft>
type McpDraft = ReturnType<typeof mcpDrafts.useDraft>

const emptyServer = (): McpServer => ({ serverName: '', transport: 'stdio', command: '', args: [], env: {}, enabled: false })

interface ResourceReadContext {
  scopeId: string
  generation: string
  editing: string | null
  readKey: string
  uri: string
  requestId: MutableRefObject<{ key: string; id: string } | null>
  setResource: (value: { key: string; value: string }) => void
  setResourceError: (value: { key: string; message: string }) => void
  setReadingKey: (key: string | null) => void
}

const performMcpResourceRead = async (context: ResourceReadContext, method: McpResourceRequest['method']): Promise<void> => {
  if (!context.editing) return
  const id = crypto.randomUUID()
  const { readKey, editing, scopeId, generation, requestId } = context
  requestId.current = { key: readKey, id }
  const current = (): boolean => requestId.current?.id === id && requestId.current.key === readKey
  context.setReadingKey(readKey)
  context.setResourceError({ key: readKey, message: '' })
  context.setResource({ key: readKey, value: '' })
  try {
    const request: McpResourceRequest = method === 'resources/read' ? { method, serverName: editing, uri: context.uri } : { method, serverName: editing }
    const result = await desktopClient.requestMcpResource({ scopeId, generation, requestId: id, request })
    if (current()) context.setResource({ key: readKey, value: JSON.stringify(result, null, 2) })
  } catch (error: unknown) {
    if (current()) context.setResourceError({ key: readKey, message: ipcErrorMessage(error, '资源读取失败。') })
  } finally {
    if (current()) {
      requestId.current = null
      context.setReadingKey(null)
    }
  }
}

const buildSubmittedServer = ({
  config,
  args,
  bindings,
  saved,
  editing,
  secret,
  secretRef,
}: {
  config: McpServer
  args: string
  bindings: string
  saved: McpSettings
  editing: string | null
  secret: string
  secretRef: string
}): McpServer => {
  const next = parseDto(
    McpServerSchema,
    config.transport === 'stdio' ? { ...config, args: args ? args.split('\n') : [], env: JSON.parse(bindings) as unknown } : { ...config, headers: JSON.parse(bindings) as unknown },
  )
  if (saved.servers.some((server) => server.serverName === next.serverName && server.serverName !== editing)) throw new Error('serverName 必须唯一。')
  if (secret && !/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(secretRef)) throw new Error('请填写有效的秘密引用名称。')
  return next
}

/** Poll confirmed MCP settings and keep the last successful state visible while retrying. */
const useMcpSettingsSync = (scopeId: string, generation: string) => {
  const [saved, setSaved] = useState<McpSettings | null>(null)
  const [readError, setReadError] = useState('')
  useVisiblePolling(
    JSON.stringify([scopeId, generation]),
    1000,
    () => desktopClient.getMcpSettings({ scopeId, generation }),
    (value): void => {
      setSaved(value)
      setReadError('')
    },
    () => setReadError('MCP 设置读取失败，正在重试。'),
  )
  return { saved, setSaved, readError, loading: saved === null && !readError }
}

/** Track the selected server and its locally edited configuration draft. */
const useMcpSettingsDraft = (scopeId: string, generation: string, saved: McpSettings | null) => {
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
  return { selection, draft, editing, conflict, config, args, bindings, secretRef, secret, memory, uri, setConfig, setArgs, setBindings, setSecretRef, setSecret, setMemory, setUri }
}

/** Manage one cancellable shared-resource read for the selected MCP server. */
const useMcpResourceRead = (scopeId: string, generation: string, editing: string | null, uri: string) => {
  const [resource, setResource] = useState({ key: '', value: '' })
  const [resourceError, setResourceError] = useState({ key: '', message: '' })
  const [readingKey, setReadingKey] = useState<string | null>(null)
  const requestId = useRef<{ key: string; id: string } | null>(null)
  const readKey = JSON.stringify([scopeId, generation, editing])
  const reading = readingKey === readKey
  useEffect(
    () => () => {
      const pending = requestId.current
      requestId.current = null
      if (pending) void desktopClient.cancelMcpResource({ scopeId, generation, requestId: pending.id }).catch(() => {})
    },
    [scopeId, generation, editing],
  )
  const cancelPending = (): void => {
    const pending = requestId.current
    requestId.current = null
    if (pending) void desktopClient.cancelMcpResource({ scopeId, generation, requestId: pending.id }).catch(() => {})
  }
  const resetResource = (): void => {
    setReadingKey(null)
    setResource({ key: '', value: '' })
  }
  const cancelActive = (): void => {
    if (requestId.current) void desktopClient.cancelMcpResource({ scopeId, generation, requestId: requestId.current.id })
  }
  const read = (method: McpResourceRequest['method']): Promise<void> => {
    if (!editing || reading) return Promise.resolve()
    return performMcpResourceRead({ scopeId, generation, editing, readKey, uri, requestId, setResource, setResourceError, setReadingKey }, method)
  }
  return { resource, resourceError, reading, read, cancelPending, resetResource, cancelActive, readKey }
}

interface McpEditorActionOptions {
  scopeId: string
  generation: string
  saved: McpSettings | null
  setSaved: (value: McpSettings) => void
  update: PanelUpdate
  selection: McpSelection
  draft: McpDraft
  editing: string | null
  conflict: boolean
  config: McpServer
  args: string
  bindings: string
  secretRef: string
  secret: string
  memory: boolean
  resource: ReturnType<typeof useMcpResourceRead>
}

/** Edit, persist and validate the currently selected MCP server draft. */
const useMcpSettingsEditorActions = ({
  scopeId,
  generation,
  saved,
  setSaved,
  update,
  selection,
  draft,
  editing,
  conflict,
  config,
  args,
  bindings,
  secretRef,
  secret,
  memory,
  resource,
}: McpEditorActionOptions) => {
  const scope = { scopeId, generation }
  const edit = (server?: McpServer): void => {
    resource.cancelPending()
    resource.resetResource()
    selection.change({ name: server?.serverName ?? null })
    update({ error: '', notice: '' })
  }
  const save = async (servers: McpServer[], secrets: Record<string, string | null> = {}, expectedRevision = saved?.revision ?? 0): Promise<boolean> => {
    if (!saved) return false
    update({ busy: true, error: '', notice: '' })
    try {
      const result = await desktopClient.saveMcpSettings({ ...scope, expectedRevision, servers, secrets, persistence: memory || !saved.protectedStorage ? 'memory' : 'protected' })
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
  const submit = async (): Promise<boolean> => {
    if (!saved || conflict) return false
    try {
      const next = buildSubmittedServer({ config, args, bindings, saved, editing, secret, secretRef })
      if (await save([...saved.servers.filter((server) => server.serverName !== editing), next], secret ? { [secretRef]: secret } : {}, draft.value.revision)) {
        draft.reset(draft.value)
        selection.reset(selection.value)
        return true
      }
      return false
    } catch (error: unknown) {
      update({ error: ipcErrorMessage(error, '请检查 MCP 配置。') })
      return false
    }
  }
  return { edit, save, submit }
}

interface McpServerListActionOptions {
  scopeId: string
  generation: string
  saved: McpSettings | null
  setSaved: (value: McpSettings) => void
  update: PanelUpdate
  editing: string | null
  edit: (server?: McpServer) => void
  save: (servers: McpServer[], secrets?: Record<string, string | null>, expectedRevision?: number) => Promise<boolean>
}

/** Server inventory mutations bound to the confirmed revision and active draft. */
const useMcpServerListActions = ({ scopeId, generation, saved, setSaved, update, editing, edit, save }: McpServerListActionOptions) => {
  const scope = { scopeId, generation }
  const toggle = (server: McpServer): void => {
    if (saved) void save(saved.servers.map((row) => (row.serverName === server.serverName ? { ...row, enabled: !row.enabled } : row)))
  }
  const reconnect = (server: McpServer): void => {
    update({ error: '' })
    void desktopClient
      .reconnectMcp({ ...scope, serverName: server.serverName })
      .then(setSaved)
      .catch(() => update({ error: '重连未完成。' }))
  }
  const remove = (server: McpServer): void => {
    if (!saved) return
    void save(saved.servers.filter((row) => row.serverName !== server.serverName))
    if (editing === server.serverName) edit()
  }
  const revoke = (secretRef: string): void => {
    if (saved) void save(saved.servers, { [secretRef]: null })
  }
  return { toggle, reconnect, remove, revoke }
}

/** Compose confirmed settings, local draft, resource browsing and server mutations. */
export const useMcpSettingsController = ({ scopeId, generation }: LocalScopeInput) => {
  const [{ busy, error, notice }, update] = useMergeState((): McpPanelState => ({ busy: false, error: '', notice: '' }))
  const sync = useMcpSettingsSync(scopeId, generation)
  const draft = useMcpSettingsDraft(scopeId, generation, sync.saved)
  const resource = useMcpResourceRead(scopeId, generation, draft.editing, draft.uri)
  const editor = useMcpSettingsEditorActions({ scopeId, generation, saved: sync.saved, setSaved: sync.setSaved, update, ...draft, ...resource, resource })
  const list = useMcpServerListActions({ scopeId, generation, saved: sync.saved, setSaved: sync.setSaved, update, editing: draft.editing, edit: editor.edit, save: editor.save })
  return { ...sync, ...draft, ...resource, ...editor, ...list, busy, error, notice, update, scopeId, generation }
}
