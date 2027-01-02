/** Polling, draft validation, OAuth, resource reads and mutations for the MCP settings panel. */

import type { LocalScopeInput } from '@workspace/shared/shell'
import { type McpResourceRequest, type McpServer, type McpSettings } from '@workspace/shared/capabilities'
import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import { toast } from 'sonner'
import { useMergeState } from '../hooks/use-merge-state.ts'
import { useVisiblePolling } from '../hooks/use-visible-polling.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { desktopClient } from '../app/clients/settings.ts'
import { settleAsync } from '../app/async-result.ts'
import {
  bindRows,
  buildMcpSubmission,
  editorFromServer,
  editorMatchesSaved,
  newBindingRow,
  newMcpEditor,
  switchAuthMode,
  suggestMcpServerName,
  useMcpSettingsDraft,
  type McpAuthMode,
  type McpBindingKind,
  type McpBindingRow,
  type McpEditorState,
  type McpOAuthDraft,
} from './mcp-settings-draft.ts'

interface McpPanelState {
  busy: boolean
  oauthBusy: boolean
}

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
    if (current()) context.setResourceError({ key: readKey, message: ipcErrorMessage(error, '读取 MCP 共享资源失败，请重试。') })
  } finally {
    if (current()) {
      requestId.current = null
      context.setReadingKey(null)
    }
  }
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
    (error) => setReadError(`MCP 设置读取失败：${ipcErrorMessage(error, '正在重试，请检查本机存储或稍后刷新。')}`),
  )
  return { saved, setSaved, readError, loading: saved === null && !readError }
}

/** Manage one cancellable shared-resource read for the open saved MCP server dialog. */
const useMcpResourceRead = (scopeId: string, generation: string, editing: string | null, uri: string) => {
  const [resource, setResource] = useState({ key: '', value: '' })
  const [resourceError, setResourceError] = useState({ key: '', message: '' })
  const [readingKey, setReadingKey] = useState<string | null>(null)
  const requestId = useRef<{ key: string; id: string } | null>(null)
  const readKey = JSON.stringify([scopeId, generation, editing, uri])
  const reading = readingKey === readKey
  useEffect(
    () => () => {
      const pending = requestId.current
      requestId.current = null
      if (pending) void desktopClient.cancelMcpResource({ scopeId, generation, requestId: pending.id }).catch(() => {})
    },
    [scopeId, generation, editing, uri],
  )
  const cancelPending = (): void => {
    const pending = requestId.current
    requestId.current = null
    if (pending) void desktopClient.cancelMcpResource({ scopeId, generation, requestId: pending.id }).catch(() => {})
  }
  const resetResource = (): void => {
    setReadingKey(null)
    setResource({ key: '', value: '' })
    setResourceError({ key: '', message: '' })
  }
  const cancelActive = (): void => {
    const pending = requestId.current
    requestId.current = null
    setReadingKey(null)
    if (pending) void desktopClient.cancelMcpResource({ scopeId, generation, requestId: pending.id }).catch(() => {})
  }
  const read = (method: McpResourceRequest['method']): Promise<void> => {
    if (!editing || reading) return Promise.resolve()
    return performMcpResourceRead({ scopeId, generation, editing, readKey, uri, requestId, setResource, setResourceError, setReadingKey }, method)
  }
  return { resource, resourceError, reading, read, cancelPending, resetResource, cancelActive, readKey }
}

/** Read whether the saved manual OAuth server currently holds an access token. */
const useMcpOAuthStatus = (scopeId: string, generation: string, saved: McpSettings | null, editing: string | null, active: boolean) => {
  const savedServer = editing ? saved?.servers.find((server) => server.serverName === editing) : undefined
  const required = Boolean(savedServer?.transport === 'streamable-http' && savedServer.oauth)
  const identity = required && savedServer?.transport === 'streamable-http' ? JSON.stringify([savedServer.url, savedServer.oauth]) : ''
  const key = JSON.stringify([scopeId, generation, editing, identity])
  const [state, setState] = useState({ key: '', authorized: false, error: '' })
  useEffect(() => {
    if (!active || !required || !editing) return
    let live = true
    void desktopClient.getMcpOAuthStatus({ scopeId, generation, serverName: editing }).then(
      (value): void => {
        if (live) setState({ key, authorized: value.authorized, error: '' })
      },
      (error: unknown): void => {
        if (live) setState({ key, authorized: false, error: ipcErrorMessage(error, 'MCP OAuth 授权状态读取失败，请重试。') })
      },
    )
    return (): void => {
      live = false
    }
  }, [active, required, editing, key, scopeId, generation])
  const current = state.key === key ? state : { key, authorized: false, error: '' }
  return {
    authorized: required && current.authorized,
    error: required ? current.error : '',
    setAuthorized: (authorized: boolean): void => setState({ key, authorized, error: '' }),
    reset: (): void => setState({ key: '', authorized: false, error: '' }),
  }
}

/** Compose confirmed settings, modal editor draft, OAuth status and server mutations. */
export const useMcpSettingsController = ({ scopeId, generation }: LocalScopeInput) => {
  const scope = { scopeId, generation }
  const [{ busy, oauthBusy }, update] = useMergeState((): McpPanelState => ({ busy: false, oauthBusy: false }))
  const sync = useMcpSettingsSync(scopeId, generation)
  const { saved, setSaved, readError, loading } = sync
  const draftState = useMcpSettingsDraft(scope, saved)
  const { editor, conflict } = draftState
  const resource = useMcpResourceRead(scopeId, generation, editor.editing, editor.uri)
  const savedServer = editor.editing ? saved?.servers.find((server) => server.serverName === editor.editing) : undefined
  const connection = editor.editing ? saved?.connections.find((row) => row.serverName === editor.editing) : undefined
  const oauth = useMcpOAuthStatus(scopeId, generation, saved, editor.editing, editor.open)
  const oauthReady = Boolean(saved && savedServer && savedServer.transport === 'streamable-http' && savedServer.oauth && editor.authMode === 'oauth' && editorMatchesSaved(editor, saved, savedServer))

  const changeEditor = (updateValue: Partial<McpEditorState> | ((current: McpEditorState) => Partial<McpEditorState>), options: { suggestName?: boolean } = {}): void => {
    draftState.change((current) => {
      const partial = typeof updateValue === 'function' ? updateValue(current) : updateValue
      const next = { ...current, ...partial }
      if (options.suggestName && !next.nameEdited) return { ...partial, serverName: suggestMcpServerName(next.transport, { command: next.command, args: next.args, url: next.url }) }
      return partial
    })
  }
  const clearResource = (): void => {
    resource.cancelPending()
    resource.resetResource()
  }

  const openAdd = (): void => {
    if (!saved) return
    clearResource()
    oauth.reset()
    draftState.setEditor(newMcpEditor(saved))
  }
  const openEdit = (server: McpServer): void => {
    if (!saved) return
    clearResource()
    oauth.reset()
    draftState.setEditor(editorFromServer(server, saved))
  }
  const cancelDialog = (): void => {
    clearResource()
    oauth.reset()
    draftState.reset()
  }
  const reloadDraft = (): void => {
    if (!saved || !editor.open) return
    const currentSaved = editor.editing ? saved.servers.find((server) => server.serverName === editor.editing) : undefined
    clearResource()
    draftState.setEditor(currentSaved ? editorFromServer(currentSaved, saved) : newMcpEditor(saved))
  }
  const rebaseDraft = (): void => {
    if (saved) draftState.change({ revision: saved.revision })
  }

  const persist = async (servers: McpServer[], secrets: Record<string, string | null>, expectedRevision: number): Promise<McpSettings | null> => {
    if (!saved) return null
    update({ busy: true })
    const outcome = await settleAsync(() => desktopClient.saveMcpSettings({ ...scope, expectedRevision, servers, secrets, persistence: 'protected' }))
    if (outcome.ok) setSaved(outcome.value)
    else toast.error(ipcErrorMessage(outcome.error, 'MCP 设置未保存，请刷新后重试。'), { id: 'mcp-settings' })
    update({ busy: false })
    return outcome.ok ? outcome.value : null
  }

  const submit = async (): Promise<boolean> => {
    if (!saved || conflict || busy || oauthBusy) return false
    let submission
    try {
      submission = buildMcpSubmission(editor, saved)
    } catch (errorValue: unknown) {
      toast.error(ipcErrorMessage(errorValue, 'MCP 配置校验失败，请检查字段后重试。'), { id: 'mcp-settings' })
      return false
    }
    const result = await persist(submission.servers, submission.secrets, editor.revision)
    if (!result) return false
    clearResource()
    draftState.reset()
    toast.success('MCP 设置已保存。', { id: 'mcp-settings-save' })
    return true
  }

  const toggle = (server: McpServer): void => {
    if (!saved || busy || oauthBusy) return
    const servers = saved.servers.map((row) => (row.serverName === server.serverName ? { ...row, enabled: !row.enabled } : row))
    void persist(servers, {}, saved.revision).then((result): void => {
      if (result) toast.success(server.enabled ? `已停用 ${server.serverName}。` : `已启用 ${server.serverName}。`, { id: 'mcp-settings-toggle' })
    })
  }

  const reconnect = async (server: McpServer): Promise<void> => {
    if (!saved || busy || oauthBusy) return
    update({ busy: true })
    const outcome = await settleAsync(() => desktopClient.reconnectMcp({ ...scope, serverName: server.serverName }))
    if (outcome.ok) setSaved(outcome.value)
    else toast.error(ipcErrorMessage(outcome.error, 'MCP 服务重连失败，请查看连接诊断后重试。'), { id: 'mcp-settings-reconnect' })
    update({ busy: false })
  }

  const remove = async (server: McpServer): Promise<boolean> => {
    if (!saved || busy || oauthBusy) return false
    const result = await persist(
      saved.servers.filter((row) => row.serverName !== server.serverName),
      {},
      saved.revision,
    )
    if (!result) return false
    clearResource()
    oauth.reset()
    draftState.reset()
    toast.success(`已移除 ${server.serverName}。`, { id: 'mcp-server-remove' })
    return true
  }

  const authorizeOAuth = async (): Promise<void> => {
    if (!saved || !savedServer || !oauthReady || busy || oauthBusy) return
    const previousSavedRevision = saved.revision
    const previousDraftRevision = editor.revision
    update({ oauthBusy: true })
    const outcome = await settleAsync(() => desktopClient.authorizeMcpOAuth({ ...scope, serverName: savedServer.serverName }))
    if (outcome.ok) {
      setSaved(outcome.value)
      if (previousDraftRevision === previousSavedRevision) draftState.change({ revision: outcome.value.revision })
      oauth.setAuthorized(true)
      toast.success('OAuth 授权已完成。', { id: 'mcp-oauth' })
    } else {
      toast.error(ipcErrorMessage(outcome.error, 'MCP OAuth 授权失败，请重试。'), { id: 'mcp-oauth' })
    }
    update({ oauthBusy: false })
  }

  const clearOAuth = async (): Promise<void> => {
    if (!saved || !savedServer || savedServer.transport !== 'streamable-http' || !savedServer.oauth || busy || oauthBusy) return
    const previousSavedRevision = saved.revision
    const previousDraftRevision = editor.revision
    update({ oauthBusy: true })
    const outcome = await settleAsync(() => desktopClient.clearMcpOAuth({ ...scope, serverName: savedServer.serverName }))
    if (outcome.ok) {
      setSaved(outcome.value)
      if (previousDraftRevision === previousSavedRevision) draftState.change({ revision: outcome.value.revision })
      oauth.setAuthorized(false)
      toast.success('OAuth 授权已清除。', { id: 'mcp-oauth' })
    } else {
      toast.error(ipcErrorMessage(outcome.error, 'MCP OAuth 授权清除失败，请重试。'), { id: 'mcp-oauth' })
    }
    update({ oauthBusy: false })
  }

  return {
    scopeId,
    generation,
    loading,
    readError,
    saved,
    savedServer,
    connection,
    busy,
    oauthBusy,
    editor,
    conflict,
    resource,
    oauth: {
      authorized: oauth.authorized,
      error: oauth.error,
      ready: oauthReady,
      authorize: authorizeOAuth,
      clear: clearOAuth,
    },
    openAdd,
    openEdit,
    cancelDialog,
    reloadDraft,
    rebaseDraft,
    submit,
    toggle,
    reconnect,
    remove,
    setServerName: (serverName: string): void => changeEditor({ serverName, nameEdited: true }),
    setTransport: (transport: McpServer['transport']): void => changeEditor({ transport }, { suggestName: true }),
    setEnabled: (enabled: boolean): void => changeEditor({ enabled }),
    setCommand: (command: string): void => changeEditor({ command }, { suggestName: true }),
    setArgs: (args: string): void => changeEditor({ args }, { suggestName: true }),
    setCwd: (cwd: string): void => changeEditor({ cwd }),
    setUrl: (url: string): void => changeEditor({ url }, { suggestName: true }),
    setAuthMode: (authMode: McpAuthMode): void => changeEditor((current) => switchAuthMode(current, authMode)),
    setBearer: (bearer: string): void => changeEditor({ bearer, ...(bearer ? { bearerCleared: false } : {}) }),
    clearBearer: (): void => changeEditor({ bearer: '', bearerCleared: true }),
    setOAuth: (patch: Partial<McpOAuthDraft>): void => changeEditor((current) => ({ oauth: { ...current.oauth, ...patch } })),
    addBindingRow: (kind: McpBindingKind): void => changeEditor((current) => (kind === 'env' ? { env: [...current.env, newBindingRow()] } : { headers: [...current.headers, newBindingRow()] })),
    updateBindingRow: (kind: McpBindingKind, id: string, patch: Partial<McpBindingRow>): void =>
      changeEditor((current) => (kind === 'env' ? { env: bindRows(current.env, id, patch) } : { headers: bindRows(current.headers, id, patch) })),
    removeBindingRow: (kind: McpBindingKind, id: string): void =>
      changeEditor((current) => (kind === 'env' ? { env: current.env.filter((row) => row.id !== id) } : { headers: current.headers.filter((row) => row.id !== id) })),
    setUri: (uri: string): void => changeEditor({ uri }),
  }
}

export type McpSettingsController = ReturnType<typeof useMcpSettingsController>
