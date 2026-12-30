/**
 * Module: renderer/settings/mcp-settings-draft
 * Responsibility: MCP editor draft model, naming suggestions, binding rows, secret refs and server serialization.
 * Boundary: local draft/serialization only; IPC mutations and feedback live in mcp-settings-state.
 */
import type { LocalScopeInput } from '@workspace/shared/shell'
import { type ManualMcpOAuthConfig, type McpServer, type McpSettings, ManualMcpServerSchema } from '@workspace/shared/capabilities'
import { canonicalJson, parseDto } from '@workspace/shared/common'
import { createSessionDraft, type Draft } from '../app/session-draft.ts'

export type McpAuthMode = 'none' | 'bearer' | 'oauth' | 'headers'
export type McpBindingKind = 'env' | 'header'

export interface McpBindingRow {
  id: string
  key: string
  value: string
  secret: boolean
  ref?: string
  stored?: boolean
}

export interface McpOAuthDraft {
  type: 'oauth' | 'mixed'
  mode: 'provided' | 'dcr' | 'cimd'
  clientId: string
  tokenEndpointAuthMethod?: 'none' | 'client_secret_basic' | 'client_secret_post'
  discovery: boolean
  authorizationUrl: string
  tokenUrl: string
  registrationUrl: string
  resource: string
  scopes: string
  defaultScopes: string[]
}

export interface McpEditorState {
  open: boolean
  editing: string | null
  revision: number
  transport: McpServer['transport']
  serverName: string
  nameEdited: boolean
  enabled: boolean
  command: string
  args: string
  cwd: string
  env: McpBindingRow[]
  url: string
  authMode: McpAuthMode
  bearer: string
  bearerKey: string
  bearerRef: string
  bearerStored: boolean
  bearerCleared: boolean
  headers: McpBindingRow[]
  oauth: McpOAuthDraft
  uri: string
}

export interface McpSubmission {
  servers: McpServer[]
  server: McpServer
  secrets: Record<string, string | null>
}

type Binding = { value: string } | { secretRef: string }

const sensitiveKey = /(?:token|secret|password|credential|api[_-]?key|authorization|cookie)/i

let bindingRowSequence = 0
const newBindingRowKey = (): string => `mcp-binding-${++bindingRowSequence}`

export const newBindingRow = (): McpBindingRow => ({ id: newBindingRowKey(), key: '', value: '', secret: false })

const defaultOAuthDraft = (): McpOAuthDraft => ({
  type: 'oauth',
  mode: 'dcr',
  clientId: '',
  discovery: true,
  authorizationUrl: '',
  tokenUrl: '',
  registrationUrl: '',
  resource: '',
  scopes: '',
  defaultScopes: [],
})

const emptyMcpEditor = (): McpEditorState => ({
  open: false,
  editing: null,
  revision: 0,
  transport: 'stdio',
  serverName: '',
  nameEdited: false,
  enabled: true,
  command: '',
  args: '',
  cwd: '',
  env: [],
  url: '',
  authMode: 'none',
  bearer: '',
  bearerKey: 'Authorization',
  bearerRef: '',
  bearerStored: false,
  bearerCleared: false,
  headers: [],
  oauth: defaultOAuthDraft(),
  uri: '',
})

const rowsFromBindings = (bindings: Record<string, Binding>): McpBindingRow[] =>
  Object.entries(bindings).map(([key, binding]): McpBindingRow =>
    'secretRef' in binding ? { id: newBindingRowKey(), key, value: '', secret: true, ref: binding.secretRef, stored: true } : { id: newBindingRowKey(), key, value: binding.value, secret: false },
  )

const oauthFromConfig = (config: ManualMcpOAuthConfig): McpOAuthDraft => ({
  type: config.type ?? 'oauth',
  mode: config.client.mode,
  clientId: config.client.clientId ?? '',
  ...(config.client.tokenEndpointAuthMethod ? { tokenEndpointAuthMethod: config.client.tokenEndpointAuthMethod } : {}),
  discovery: config.discovery === true && !(config.authorizationUrl && config.tokenUrl),
  authorizationUrl: config.authorizationUrl ?? '',
  tokenUrl: config.tokenUrl ?? '',
  registrationUrl: config.registrationUrl ?? '',
  resource: config.resource ?? '',
  scopes: (config.baseScopes ?? []).join(' '),
  defaultScopes: config.defaultScopes ?? [],
})

export const newMcpEditor = (saved: McpSettings): McpEditorState => ({ ...emptyMcpEditor(), open: true, revision: saved.revision })

export const editorFromServer = (server: McpServer, saved: McpSettings): McpEditorState => {
  const base: McpEditorState = {
    ...emptyMcpEditor(),
    open: true,
    editing: server.serverName,
    revision: saved.revision,
    transport: server.transport,
    serverName: server.serverName,
    nameEdited: true,
    enabled: server.enabled,
    uri: '',
  }
  if (server.transport === 'stdio') return { ...base, command: server.command, args: server.args.join('\n'), cwd: server.cwd ?? '', env: rowsFromBindings(server.env) }
  const headers = rowsFromBindings(server.headers)
  const entries = Object.entries(server.headers)
  const bearerEntry = entries.length === 1 ? entries[0] : undefined
  if (server.oauth) return { ...base, url: server.url, authMode: 'oauth', headers, oauth: oauthFromConfig(server.oauth) }
  if (bearerEntry && bearerEntry[0].toLowerCase() === 'authorization' && 'secretRef' in bearerEntry[1]) {
    return {
      ...base,
      url: server.url,
      authMode: 'bearer',
      headers,
      bearerKey: bearerEntry[0],
      bearerRef: bearerEntry[1].secretRef,
      bearerStored: true,
    }
  }
  return { ...base, url: server.url, authMode: entries.length ? 'headers' : 'none', headers }
}

const basename = (value: string): string =>
  value
    .replace(/^['"]|['"]$/g, '')
    .split(/[\\/]/)
    .pop() ?? ''

const packageName = (value: string): string => {
  let name = value.trim().replace(/^['"]|['"]$/g, '')
  if (name.startsWith('@')) {
    const slash = name.indexOf('/')
    if (slash >= 0) name = name.slice(slash + 1)
    else return ''
  } else if (name.includes('/')) name = name.split('/').pop() ?? ''
  const version = name.indexOf('@')
  if (version > 0) name = name.slice(0, version)
  return name.replace(/\.[A-Za-z0-9]{1,8}$/, '')
}

const slug = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

const runners = new Set(['npx', 'pnpm', 'pnpx', 'bunx', 'uvx', 'uv', 'node', 'deno'])

/** Suggest a concise, editable server name from a command/args or remote URL. */
export const suggestMcpServerName = (transport: McpServer['transport'], input: { command: string; args: string; url: string }): string => {
  if (transport === 'streamable-http') {
    const raw = input.url.trim()
    if (!raw) return ''
    try {
      const parsed = new URL(raw)
      const host = parsed.hostname.replace(/^www\./i, '')
      const path = parsed.pathname.split('/').filter(Boolean).pop() ?? ''
      return slug(host || path).slice(0, 80) || (path ? slug(path).slice(0, 80) : '')
    } catch {
      const host = raw.replace(/^[a-z]+:\/\//i, '').split(/[/?#]/)[0] ?? ''
      return slug(host).slice(0, 80)
    }
  }
  const command = input.command.trim()
  if (!command) return ''
  const commandBase = basename(command)
  const args = input.args
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  let source = commandBase
  if (runners.has(commandBase.toLowerCase())) {
    const candidate = args.find((arg) => !arg.startsWith('-') && arg !== 'dlx' && arg !== 'exec')
    if (candidate) source = packageName(candidate)
  }
  const name = slug(source).slice(0, 80)
  return name || 'mcp-server'
}

const part = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 22) || 'value'

const generateSecretRef = (serverName: string, kind: 'env' | 'header' | 'token', key: string, usedRefs: Set<string>): string => {
  const base = `mcp_${kind}_${part(serverName)}_${part(key)}`.slice(0, 74)
  let candidate = base
  let suffix = 2
  while (usedRefs.has(candidate)) {
    candidate = `${base.slice(0, 76)}_${suffix++}`
  }
  usedRefs.add(candidate)
  return candidate
}

const serializeBindings = (rows: readonly McpBindingRow[], kind: McpBindingKind, serverName: string, usedRefs: Set<string>, secrets: Record<string, string | null>): Record<string, Binding> => {
  const label = kind === 'env' ? '环境变量' : '请求头'
  const bindings: Record<string, Binding> = {}
  const keys = new Set<string>()
  for (const row of rows) {
    const key = row.key.trim()
    if (!key) {
      if (row.value === '' && !row.stored && !row.ref) continue
      throw new Error(`${label}名称不能为空。`)
    }
    if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key)) throw new Error(`${label}名称无效。`)
    if (keys.has(key)) throw new Error(`${label}名称不能重复。`)
    keys.add(key)
    if (!row.secret) {
      if (sensitiveKey.test(key)) throw new Error(`${label}“${key}”包含凭据名称，请将类型设为秘密值。`)
      bindings[key] = { value: row.value }
      continue
    }
    const ref = row.ref || generateSecretRef(serverName, kind, key, usedRefs)
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(ref)) throw new Error('内部秘密引用无效，请移除该行后重试。')
    usedRefs.add(ref)
    if (row.value.length > 0) secrets[ref] = row.value
    else if (!row.stored) throw new Error(`请填写 ${key} 的秘密值。`)
    bindings[key] = { secretRef: ref }
  }
  return bindings
}

const oauthConfig = (draft: McpOAuthDraft): ManualMcpOAuthConfig => {
  const clientId = draft.clientId.trim()
  if (draft.mode === 'provided' && !clientId) throw new Error('请填写 OAuth 客户端 ID。')
  if (draft.mode === 'cimd' && !clientId) throw new Error('请填写 OAuth 客户端元数据 URL。')
  const scopes = [
    ...new Set(
      draft.scopes
        .split(/[\s,]+/)
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ]
  if (scopes.length > 32) throw new Error('OAuth 权限范围超过 32 项。')
  const explicitEndpoints = Boolean(draft.authorizationUrl.trim() && draft.tokenUrl.trim())
  return {
    type: draft.type,
    ...(draft.authorizationUrl.trim() ? { authorizationUrl: draft.authorizationUrl.trim() } : {}),
    ...(draft.tokenUrl.trim() ? { tokenUrl: draft.tokenUrl.trim() } : {}),
    ...(draft.registrationUrl.trim() ? { registrationUrl: draft.registrationUrl.trim() } : {}),
    ...(draft.discovery && !explicitEndpoints ? { discovery: true } : {}),
    client: {
      mode: draft.mode,
      ...(clientId ? { clientId } : {}),
      ...(draft.tokenEndpointAuthMethod ? { tokenEndpointAuthMethod: draft.tokenEndpointAuthMethod } : {}),
    },
    ...(scopes.length ? { baseScopes: scopes } : {}),
    ...(draft.defaultScopes.length ? { defaultScopes: draft.defaultScopes } : {}),
    ...(draft.resource.trim() ? { resource: draft.resource.trim() } : {}),
  }
}

const collectServerRefs = (servers: readonly McpServer[]): Set<string> => {
  const refs = new Set<string>()
  servers.forEach((server) =>
    Object.values(server.transport === 'stdio' ? server.env : server.headers).forEach((binding) => {
      if ('secretRef' in binding) refs.add(binding.secretRef)
    }),
  )
  return refs
}

const bearerValue = (token: string): string => (/^Bearer\s+/i.test(token) ? token : `Bearer ${token}`)

/** Build one manual server and the exact secrets map from the local editor draft. */
export const buildMcpSubmission = (editor: McpEditorState, saved: McpSettings): McpSubmission => {
  if (!editor.serverName.trim()) throw new Error('请填写服务名称。')
  const usedRefs = new Set(saved.secretRefs)
  const secrets: Record<string, string | null> = {}
  let raw: unknown
  if (editor.transport === 'stdio') {
    raw = {
      serverName: editor.serverName,
      enabled: editor.enabled,
      transport: 'stdio',
      command: editor.command,
      args: editor.args === '' ? [] : editor.args.split('\n'),
      env: serializeBindings(editor.env, 'env', editor.serverName, usedRefs, secrets),
      ...(editor.cwd.trim() ? { cwd: editor.cwd } : {}),
    }
  } else {
    let headers: Record<string, Binding>
    if (editor.authMode === 'none') headers = {}
    else if (editor.authMode === 'oauth') headers = serializeBindings(editor.headers, 'header', editor.serverName, usedRefs, secrets)
    else if (editor.authMode === 'headers') headers = serializeBindings(editor.headers, 'header', editor.serverName, usedRefs, secrets)
    else {
      headers = serializeBindings(
        editor.headers.filter((row) => row.key.trim().toLowerCase() !== 'authorization'),
        'header',
        editor.serverName,
        usedRefs,
        secrets,
      )
      const token = editor.bearer.trim()
      const key = editor.bearerKey || 'Authorization'
      if (token) {
        const ref = editor.bearerRef || generateSecretRef(editor.serverName, 'token', key, usedRefs)
        usedRefs.add(ref)
        secrets[ref] = bearerValue(token)
        headers[key] = { secretRef: ref }
      } else if (editor.bearerStored && editor.bearerRef && !editor.bearerCleared) {
        headers[key] = { secretRef: editor.bearerRef }
      } else if (!editor.bearerCleared) throw new Error('请填写 Bearer Token。')
    }
    raw = {
      serverName: editor.serverName,
      enabled: editor.enabled,
      transport: 'streamable-http',
      url: editor.url.trim(),
      headers,
      ...(editor.authMode === 'oauth' ? { oauth: oauthConfig(editor.oauth) } : {}),
    }
  }
  const server: McpServer = parseDto(ManualMcpServerSchema, raw)
  if (saved.servers.some((row) => row.serverName === server.serverName && row.serverName !== editor.editing)) throw new Error('serverName 必须唯一。')
  const previous = editor.editing ? saved.servers.find((row) => row.serverName === editor.editing) : undefined
  const servers = [...saved.servers.filter((row) => row.serverName !== editor.editing), server]
  if (previous) {
    const retained = new Set([...collectServerRefs(servers), ...collectServerRefs(saved.pluginServers ?? [])])
    collectServerRefs([previous]).forEach((ref) => {
      if (!retained.has(ref) && !Object.hasOwn(secrets, ref) && saved.secretRefs.includes(ref)) secrets[ref] = null
    })
  }
  return { servers, server, secrets }
}

/** Whether the current editor draft serializes to the saved server shown in the OAuth panel. */
export const editorMatchesSaved = (editor: McpEditorState, saved: McpSettings, savedServer: McpServer): boolean => {
  try {
    const submission = buildMcpSubmission(editor, saved)
    return Object.keys(submission.secrets).length === 0 && canonicalJson(submission.server) === canonicalJson(savedServer)
  } catch {
    return false
  }
}

/** Apply local auth-mode switches without discarding unrelated preserved headers when possible. */
export const switchAuthMode = (editor: McpEditorState, mode: McpAuthMode): McpEditorState => {
  if (editor.authMode === mode) return editor
  let headers = editor.headers
  let bearer = editor.bearer
  let bearerRef = editor.bearerRef
  let bearerStored = editor.bearerStored
  let bearerKey = editor.bearerKey
  let bearerCleared = editor.bearerCleared
  if (mode === 'bearer') {
    const authIndex = headers.findIndex((row) => row.key.trim().toLowerCase() === 'authorization')
    if (authIndex >= 0) {
      const row = headers[authIndex]!
      if (row.secret) {
        bearerKey = row.key.trim()
        if (row.ref) {
          bearerRef = row.ref
          bearerStored = row.stored === true
          if (row.value) {
            bearer = row.value.replace(/^Bearer\s+/i, '')
            bearerCleared = false
          }
        } else {
          bearerRef = ''
          bearerStored = false
          bearer = row.value.replace(/^Bearer\s+/i, '')
          bearerCleared = false
        }
        headers = headers.filter((_row, index) => index !== authIndex)
      }
    }
  } else if (mode === 'headers' && editor.authMode === 'bearer') {
    const authIndex = headers.findIndex((entry) => entry.key.trim().toLowerCase() === 'authorization')
    if (!bearerCleared && (bearerStored || bearer.trim())) {
      const token = bearer.trim()
      const row: McpBindingRow =
        bearerStored && !token
          ? { id: newBindingRowKey(), key: bearerKey || 'Authorization', value: '', secret: true, ref: bearerRef, stored: true }
          : { id: newBindingRowKey(), key: bearerKey || 'Authorization', value: token ? bearerValue(token) : '', secret: true, ...(bearerRef ? { ref: bearerRef } : {}) }
      headers = authIndex >= 0 ? headers.map((entry, index) => (index === authIndex ? row : entry)) : [...headers, row]
    } else if (authIndex >= 0) {
      headers = headers.filter((_entry, index) => index !== authIndex)
    }
  }
  if (mode === 'none') headers = []
  if (mode === 'oauth') headers = headers.filter((row) => row.key.trim().toLowerCase() !== 'authorization')
  return { ...editor, authMode: mode, headers, bearer, bearerKey, bearerRef, bearerStored, bearerCleared }
}

export const bindRows = (rows: readonly McpBindingRow[], id: string, patch: Partial<McpBindingRow>): McpBindingRow[] =>
  rows.map((row) =>
    row.id === id
      ? {
          ...row,
          ...patch,
          ...(patch.key !== undefined && patch.secret === undefined && !row.secret && sensitiveKey.test(patch.key) ? { secret: true } : {}),
        }
      : row,
  )

const mcpEditorDrafts = createSessionDraft<McpEditorState>()

export interface McpSettingsDraft {
  draft: Draft<McpEditorState>
  editor: McpEditorState
  conflict: boolean
  change: (update: Partial<McpEditorState> | ((current: McpEditorState) => Partial<McpEditorState>)) => void
  setEditor: (next: McpEditorState) => void
  reset: () => void
}

/** Session draft for the MCP editor dialog, keyed by active Profile scope. */
export const useMcpSettingsDraft = (scope: LocalScopeInput, saved: McpSettings | null): McpSettingsDraft => {
  const draft = mcpEditorDrafts.useDraft(scope, 'editor', emptyMcpEditor())
  const editor = draft.value
  const conflict = draft.edited && editor.open && !!saved && editor.revision !== saved.revision
  const change = (update: Partial<McpEditorState> | ((current: McpEditorState) => Partial<McpEditorState>)): void => {
    draft.change(update)
  }
  const setEditor = (next: McpEditorState): void => {
    draft.reset(draft.value)
    draft.change(next)
  }
  const reset = (): void => {
    draft.reset(draft.value)
  }
  return { draft, editor, conflict, change, setEditor, reset }
}
