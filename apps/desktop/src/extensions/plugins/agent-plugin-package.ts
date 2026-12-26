/**
 * Agent Plugins portable/Codex manifest parsing and immutable local package snapshots.
 * Package contents are bounded, hashed and never executed; unsupported components become structured compatibility reports.
 */
import { createHash, randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { chmod, lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import {
  PluginInterfaceSchema,
  type PluginCompatibilityIssue,
  type PluginHookHandler,
  type PluginHookSummary,
  type PluginInterface,
  type PluginManifest,
  type PluginMcpServer,
} from '@workspace/shared/capabilities'
import { canonicalJson, parseDto, snapshotJsonValue } from '@workspace/shared/common'
import { parseSkill } from '../skills/filesystem-skill-parse.ts'
import { readPackageEntry, readLocalPackageTree, type LocalPackageFile, type LocalPackageTree } from './plugin-package-tree.ts'

const portablePluginSchema = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'
const portableMcpSchema = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json'
const pluginNamePattern = /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/
const maxPackageBytes = 128 * 1024 * 1024
const maxManifestBytes = 4 * 1024 * 1024
const maxSkillBytes = 65536
const maxInterfaceAssetBytes = 24 * 1024

export interface ParsedPluginSkill {
  name: string
  description: string
  version: string
  text: string
  files: Record<string, string>
}

export interface ParsedAgentPlugin {
  manifest: PluginManifest
  skills: ParsedPluginSkill[]
  mcpServers: PluginMcpServer[]
}

export interface InspectedAgentPlugin {
  root: string
  digest: string
  files: ReadonlyMap<string, LocalPackageFile>
  parsed: ParsedAgentPlugin
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const assertString = (value: unknown, label: string, max = 4096): string => {
  if (typeof value !== 'string' || !value || value.length > max) throw new Error(`${label} 必须是非空字符串（最多 ${max} 字符）`)
  return value
}

const optionalString = (value: unknown, label: string, max = 4096): string | undefined => (value === undefined ? undefined : assertString(value, label, max))

const parseJsonFile = (content: Buffer, label: string): unknown => {
  try {
    return JSON.parse(content.toString('utf8'))
  } catch {
    throw new Error(`${label} 不是有效 JSON`)
  }
}

const containedPath = (root: string, candidate: string, label: string): string => {
  const base = resolve(root)
  const target = resolve(candidate)
  const rel = relative(base, target)
  if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || rel.startsWith(sep) || /^[a-zA-Z]:/.test(rel)) throw new Error(`${label} 超出插件包允许目录`)
  return target
}

const physicalContainedPath = (root: string, candidate: string, label: string): string => {
  const lexical = containedPath(root, candidate, label)
  let realRoot: string
  let realTarget: string
  try {
    realRoot = realpathSync.native(root)
    realTarget = realpathSync.native(lexical)
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return lexical
    throw new Error(`${label} 无法验证物理路径`, { cause: error })
  }
  const rel = relative(realRoot, realTarget)
  if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || rel.startsWith(sep) || /^[a-zA-Z]:/.test(rel)) throw new Error(`${label} 超出插件包允许目录`)
  return realTarget
}

const validPluginCwd = (cwd: string): boolean => /^(?:\.\/|\$\{PLUGIN_ROOT\}(?:[\\/]|$)|\$\{PLUGIN_DATA\}(?:[\\/]|$))/.test(cwd) && !cwd.replaceAll('\\', '/').split('/').includes('..')

const resolveInside = (root: string, relativePath: string): string => {
  if (!relativePath || relativePath.includes('\0') || relativePath.startsWith('/') || /^[a-zA-Z]:/.test(relativePath)) throw new Error('插件路径必须是根目录内的相对路径')
  const normalized = relativePath.replaceAll('\\', '/')
  if (normalized.split('/').some((part) => !part || part === '..' || part === '.')) throw new Error('插件路径不得包含 . 或 ..')
  const target = join(root, ...normalized.split('/'))
  const rel = relative(root, target)
  if (!rel || rel.startsWith(`..${sep}`) || rel === '..') throw new Error('插件路径超出包根目录')
  return target
}

const readVerifiedFile = async (root: string, files: ReadonlyMap<string, LocalPackageFile>, path: string, limit = maxManifestBytes): Promise<Buffer> => {
  const expected = files.get(path)
  if (!expected) throw new Error(`缺少必需文件：${path}`)
  const read = await readPackageEntry(join(root, ...path.split('/')), limit, true)
  if (read.hash !== expected.hash || read.mode !== expected.mode || !read.content) throw new Error(`插件包在检查后发生变化：${path}`)
  return read.content
}

const readOptionalVerifiedFile = async (root: string, files: ReadonlyMap<string, LocalPackageFile>, path: string, limit = maxManifestBytes): Promise<Buffer | undefined> => {
  if (!files.has(path)) return undefined
  return readVerifiedFile(root, files, path, limit)
}

const routeType = (value: unknown): 'stdio' | 'streamable-http' | 'sse' | undefined => {
  if (value === 'stdio' || value === 'streamable-http' || value === 'sse') return value
  if (value === 'http') return 'streamable-http'
  return undefined
}

interface ParseContext {
  root: string
  files: ReadonlyMap<string, LocalPackageFile>
  issues: PluginCompatibilityIssue[]
}

const issue = (issues: PluginCompatibilityIssue[], component: string, status: PluginCompatibilityIssue['status'], message: string): void => {
  if (issues.length >= 64) return
  if (issues.length === 63) {
    issues.push({ component: 'compatibility', status: 'ignored', message: '兼容性报告超过 64 项，其余项已省略。' })
    return
  }
  issues.push({ component: component.slice(0, 120), status, message: message.slice(0, 2000) })
}

const parseSkillFiles = async (context: ParseContext, directories: readonly string[]): Promise<ParsedPluginSkill[]> => {
  const skills: ParsedPluginSkill[] = []
  for (const directory of directories.slice(0, 64)) {
    const prefix = `${directory}/`
    const entries = [...context.files.keys()].filter((path) => path.startsWith(prefix) && path.slice(prefix.length).split('/').length === 2 && path.endsWith('/SKILL.md'))
    for (const path of entries.sort()) {
      if (skills.length >= 64) {
        issue(context.issues, path, 'unsupported', '技能数量超过 64 个上限，其余技能已忽略。')
        break
      }
      const raw = await readVerifiedFile(context.root, context.files, path, maxSkillBytes)
      let parsed: ReturnType<typeof parseSkill>
      try {
        parsed = parseSkill(raw.toString('utf8'))
      } catch (error: unknown) {
        throw new Error(`技能文件无效：${path}：${error instanceof Error ? error.message : '无法解析'}`, { cause: error })
      }
      if (skills.some((skill) => skill.name === parsed.metadata.name)) throw new Error(`插件内技能名称重复：${parsed.metadata.name}`)
      const skillDirectory = path.slice(0, path.lastIndexOf('/') + 1)
      const files: Record<string, string> = {}
      let total = 0
      for (const extra of [...context.files.keys()].filter((entry) => entry.startsWith(skillDirectory) && entry !== path).sort()) {
        const relativeFile = extra.slice(skillDirectory.length)
        if (!/^(?:references|scripts|assets)\/(?:(?!\.\.?\/|\.\.?$)[A-Za-z0-9._-]+\/)*(?!\.\.?\/|\.\.?$)[A-Za-z0-9._-]+$/.test(relativeFile)) {
          issue(context.issues, extra, 'ignored', '技能目录中未识别的文件已忽略。')
          continue
        }
        const content = await readVerifiedFile(context.root, context.files, extra, maxSkillBytes)
        let text: string
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(content)
        } catch {
          issue(context.issues, extra, 'ignored', '技能附带文件不是 UTF-8 文本，已忽略。')
          continue
        }
        total += content.byteLength
        if (Object.keys(files).length >= 64 || total > 262144) throw new Error(`技能附带文件超过限额：${parsed.metadata.name}`)
        files[relativeFile] = text
      }
      skills.push({ name: parsed.metadata.name, description: parsed.metadata.description, version: parsed.metadata.version, text: raw.toString('utf8'), files })
    }
  }
  return skills
}

const oauthUrl = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || value.length > 2048) throw new Error(`${label} 无效`)
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new Error(`${label} 无效`)
  }
  const loopback = parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)
  if ((parsed.protocol !== 'https:' && !loopback) || parsed.username || parsed.password || parsed.hash) throw new Error(`${label} 必须使用 HTTPS 且不得包含凭据或片段`)
  return parsed.toString()
}

const parseMcpOAuthConfig = (context: ParseContext, name: string, raw: unknown): import('@workspace/shared/capabilities').McpOAuthConfig | undefined => {
  if (!isRecord(raw)) throw new Error(`MCP ${name} 的 OAuth 配置必须是对象`)
  if (raw.type === 'none') return undefined
  if (raw.type !== undefined && raw.type !== 'oauth' && raw.type !== 'mixed') throw new Error(`MCP ${name} 的 OAuth type 无效`)
  if (raw.discovery !== undefined && typeof raw.discovery !== 'boolean') throw new Error(`MCP ${name} 的 OAuth discovery 无效`)
  const discovery = raw.discovery === true
  if (!discovery && (raw.authorizationUrl === undefined || raw.tokenUrl === undefined)) throw new Error(`MCP ${name} 的 OAuth 需要 authorizationUrl 与 tokenUrl，或声明 discovery: true`)
  const authorizationUrl = raw.authorizationUrl === undefined ? undefined : oauthUrl(raw.authorizationUrl, `MCP ${name} 的 authorizationUrl`)
  const tokenUrl = raw.tokenUrl === undefined ? undefined : oauthUrl(raw.tokenUrl, `MCP ${name} 的 tokenUrl`)
  if (!isRecord(raw.client)) throw new Error(`MCP ${name} 的 OAuth client 必须是对象`)
  const mode = raw.client.mode
  if (mode !== 'provided' && mode !== 'dcr' && mode !== 'cimd') throw new Error(`MCP ${name} 的 OAuth client.mode 无效`)
  if (raw.client.clientSecret !== undefined) issue(context.issues, `mcp:${name}.oauth`, 'ignored', 'OAuth clientSecret 不得写入插件包，已忽略；请在连接时由用户提供。')
  const rawClientId = raw.client.clientId
  if (rawClientId !== undefined && (typeof rawClientId !== 'string' || !rawClientId || rawClientId.length > 2048)) throw new Error(`MCP ${name} 的 OAuth clientId 无效`)
  if ((mode === 'provided' || mode === 'cimd') && !rawClientId) throw new Error(`MCP ${name} 的 ${mode} OAuth client 需要 clientId`)
  const clientId = mode === 'cimd' && rawClientId ? oauthUrl(rawClientId, `MCP ${name} 的 CIMD clientId URL`) : rawClientId
  const registrationUrl = raw.registrationUrl === undefined ? undefined : oauthUrl(raw.registrationUrl, `MCP ${name} 的 registrationUrl`)
  if (mode === 'dcr' && !registrationUrl && !discovery) throw new Error(`MCP ${name} 的 DCR OAuth 需要 registrationUrl（或 discovery 自动发现）`)
  const tokenEndpointAuthMethod = raw.client.tokenEndpointAuthMethod
  if (tokenEndpointAuthMethod !== undefined && !['none', 'client_secret_basic', 'client_secret_post'].includes(String(tokenEndpointAuthMethod)))
    throw new Error(`MCP ${name} 的 tokenEndpointAuthMethod 无效`)
  const scopes = (value: unknown, label: string): string[] | undefined => {
    if (value === undefined) return undefined
    if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim()) || value.length > 32) throw new Error(`MCP ${name} 的 ${label} 无效`)
    return value as string[]
  }
  const baseScopes = scopes(raw.baseScopes, 'baseScopes')
  const defaultScopes = scopes(raw.defaultScopes, 'defaultScopes')
  const resource = raw.resource === undefined ? undefined : oauthUrl(raw.resource, `MCP ${name} 的 resource`)
  return {
    type: raw.type === 'mixed' ? 'mixed' : 'oauth',
    ...(authorizationUrl ? { authorizationUrl } : {}),
    ...(tokenUrl ? { tokenUrl } : {}),
    ...(registrationUrl ? { registrationUrl } : {}),
    ...(discovery ? { discovery: true } : {}),
    client: {
      mode,
      ...(clientId ? { clientId } : {}),
      ...(tokenEndpointAuthMethod ? { tokenEndpointAuthMethod: tokenEndpointAuthMethod as 'none' | 'client_secret_basic' | 'client_secret_post' } : {}),
    },
    ...(baseScopes ? { baseScopes } : {}),
    ...(defaultScopes ? { defaultScopes } : {}),
    ...(resource ? { resource } : {}),
  }
}

const parseMcpServerEntry = (context: ParseContext, name: string, raw: unknown): PluginMcpServer | null => {
  if (!isRecord(raw)) {
    issue(context.issues, `mcp:${name}`, 'unsupported', 'MCP server 定义必须是对象，已忽略。')
    return null
  }
  const extensions = isRecord(raw.extensions) ? raw.extensions : undefined
  const openai = extensions && isRecord(extensions['com.openai']) ? extensions['com.openai'] : undefined
  const authRaw = openai && 'auth' in openai ? openai.auth : raw.oauth
  const rawType = routeType(raw.type ?? (raw.command ? 'stdio' : raw.url ? 'streamable-http' : undefined))
  if (rawType === 'sse') {
    issue(context.issues, `mcp:${name}`, 'unsupported', '旧版 SSE 传输尚不支持，已跳过该 server。')
    return null
  }
  if (!rawType) throw new Error(`MCP ${name} 的传输类型无效`)
  if (!/^\S{1,80}$/.test(name)) {
    issue(context.issues, `mcp:${name}`, 'unsupported', 'MCP server 名称无效，已忽略。')
    return null
  }
  if (rawType === 'stdio') {
    const command = assertString(raw.command, `MCP ${name} 的 command`, 32768)
    const args = raw.args === undefined ? [] : raw.args
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string' || arg.length > 8192) || args.length > 128) throw new Error(`MCP ${name} 的 args 无效`)
    const env = raw.env === undefined ? {} : raw.env
    if (!isRecord(env) || Object.entries(env).some(([key, value]) => !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key) || typeof value !== 'string' || value.length > 8192))
      throw new Error(`MCP ${name} 的 env 无效`)
    if ('PLUGIN_ROOT' in env || 'PLUGIN_DATA' in env) throw new Error(`MCP ${name} 不得覆盖 PLUGIN_ROOT/PLUGIN_DATA`)
    const cwd = optionalString(raw.cwd, `MCP ${name} 的 cwd`, 32768)
    if (cwd && !validPluginCwd(cwd)) throw new Error(`MCP ${name} 的 cwd 必须位于插件根目录或插件数据目录内`)
    return { serverName: name, transport: 'stdio', command, args: args as string[], env: env as Record<string, string>, ...(cwd ? { cwd } : {}) }
  }
  const url = assertString(raw.url, `MCP ${name} 的 url`, 2048)
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`MCP ${name} 的 url 无效`)
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error(`MCP ${name} 的 url 不得包含凭据`)
  const headers = raw.headers === undefined ? {} : raw.headers
  if (!isRecord(headers) || Object.entries(headers).some(([key, value]) => !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key) || typeof value !== 'string' || value.length > 8192))
    throw new Error(`MCP ${name} 的 headers 无效`)
  const oauth = authRaw === undefined ? undefined : parseMcpOAuthConfig(context, name, authRaw)
  return { serverName: name, transport: 'streamable-http', url, headers: headers as Record<string, string>, ...(oauth ? { oauth } : {}) }
}

const parseMcpServers = async (context: ParseContext, document: unknown, label: string, schemaRequired: boolean, legacy: boolean): Promise<PluginMcpServer[]> => {
  if (!isRecord(document)) throw new Error(`${label} 必须是对象`)
  if (schemaRequired) {
    const schema = document.$schema
    if (schema !== portableMcpSchema) throw new Error(`${label} 的 $schema 必须为 ${portableMcpSchema}`)
  }
  const rawServers = isRecord(document.mcpServers)
    ? document.mcpServers
    : legacy && isRecord(document.mcp_servers)
      ? document.mcp_servers
      : legacy
        ? Object.fromEntries(Object.entries(document).filter(([key]) => key !== '$schema'))
        : undefined
  if (!rawServers || Object.keys(rawServers).length === 0) throw new Error(`${label} 缺少 mcpServers`)
  const names = Object.keys(rawServers)
  if (names.length > 32) issue(context.issues, 'mcp', 'unsupported', 'MCP server 超过 32 个上限，多余项已忽略。')
  return names
    .slice(0, 32)
    .map((name) => parseMcpServerEntry(context, name, rawServers[name]))
    .filter((server): server is PluginMcpServer => server !== null)
}

const hookMatcher = (value: unknown): string | undefined => {
  if (value === undefined || value === '') return undefined
  if (typeof value !== 'string' || value.length > 200) throw new Error('hook matcher 无效')
  try {
    new RegExp(value)
  } catch {
    throw new Error('hook matcher 不是有效正则表达式')
  }
  return value
}

const parseHookHandler = (context: ParseContext, event: string, matcher: string | undefined, raw: unknown): PluginHookHandler | null => {
  if (!isRecord(raw)) throw new Error(`hook ${event} 的 handler 必须是对象`)
  const declaredType = raw.type
  if (declaredType === 'prompt' || declaredType === 'agent') {
    issue(context.issues, `hooks:${event}`, 'unsupported', `${String(declaredType)} hook 不执行，已跳过。`)
    return null
  }
  const type = declaredType ?? (typeof raw.command === 'string' ? 'command' : raw.server !== undefined ? 'mcp_tool' : undefined)
  if (type !== 'command' && type !== 'mcp_tool') throw new Error(`hook ${event} 的 handler 类型无效`)
  const statusMessage = raw.statusMessage === undefined ? undefined : assertString(raw.statusMessage, 'hook statusMessage', 500)
  const timeoutSeconds =
    raw.timeout === undefined
      ? undefined
      : (() => {
          if (typeof raw.timeout !== 'number' || !Number.isFinite(raw.timeout) || raw.timeout < 0.1 || raw.timeout > 3600) throw new Error('hook timeout 无效')
          return raw.timeout
        })()
  if (type === 'command') {
    const command = assertString(raw.command, `hook ${event} 的 command`, 4096)
    if (command.includes('\0')) throw new Error(`hook ${event} 的 command 无效`)
    const argsRaw = raw.args === undefined ? [] : raw.args
    if (!Array.isArray(argsRaw) || argsRaw.some((arg) => typeof arg !== 'string' || arg.length > 8192) || argsRaw.length > 128) throw new Error(`hook ${event} 的 args 无效`)
    const windowsRaw = raw.commandWindows
    let commandWindows: { command: string; args?: string[] } | undefined
    if (windowsRaw !== undefined) {
      if (!isRecord(windowsRaw)) throw new Error(`hook ${event} 的 commandWindows 必须是对象`)
      const windowsCommand = assertString(windowsRaw.command, `hook ${event} 的 commandWindows.command`, 4096)
      if (windowsCommand.includes('\0')) throw new Error(`hook ${event} 的 commandWindows.command 无效`)
      const windowsArgs = windowsRaw.args === undefined ? [] : windowsRaw.args
      if (!Array.isArray(windowsArgs) || windowsArgs.some((arg) => typeof arg !== 'string' || arg.length > 8192) || windowsArgs.length > 128)
        throw new Error(`hook ${event} 的 commandWindows.args 无效`)
      commandWindows = { command: windowsCommand, args: windowsArgs as string[] }
    }
    if (raw.async !== undefined && typeof raw.async !== 'boolean') throw new Error(`hook ${event} 的 async 无效`)
    if (raw.async === true && event === 'SessionEnd') throw new Error('SessionEnd hook 不支持 async')
    return {
      event,
      type,
      ...(matcher ? { matcher } : {}),
      command,
      args: argsRaw as string[],
      ...(commandWindows ? { commandWindows } : {}),
      ...(raw.async === true ? { async: true } : {}),
      ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
      ...(statusMessage ? { statusMessage } : {}),
    }
  }
  if (event === 'SessionEnd') throw new Error('SessionEnd hook 不支持 mcp_tool')
  const server = assertString(raw.server, `hook ${event} 的 server`, 80)
  if (!/^\S{1,80}$/.test(server)) throw new Error(`hook ${event} 的 server 无效`)
  const tool = assertString(raw.tool, `hook ${event} 的 tool`, 128)
  const input = raw.input === undefined ? undefined : snapshotJsonValue(raw.input)
  if (input !== undefined && (typeof input !== 'object' || input === null || Array.isArray(input))) throw new Error(`hook ${event} 的 input 必须是对象`)
  if (raw.async !== undefined && typeof raw.async !== 'boolean') throw new Error(`hook ${event} 的 async 无效`)
  if (raw.async === true && event === 'SessionEnd') throw new Error('SessionEnd hook 不支持 async')
  return {
    event,
    type,
    ...(matcher ? { matcher } : {}),
    server,
    tool,
    ...(input !== undefined ? { input } : {}),
    ...(raw.async === true ? { async: true } : {}),
    ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
    ...(statusMessage ? { statusMessage } : {}),
  }
}

const parseHookDescriptor = (context: ParseContext, descriptor: unknown, entries: PluginHookHandler[]): string[] => {
  if (!isRecord(descriptor)) throw new Error('hooks 配置必须是对象')
  if (descriptor.$schema !== undefined && typeof descriptor.$schema !== 'string') throw new Error('hooks $schema 无效')
  const events = isRecord(descriptor.hooks) ? descriptor.hooks : descriptor
  const names: string[] = []
  for (const [event, value] of Object.entries(events)) {
    if (event === '$schema') continue
    if (!/^[A-Z][A-Za-z]{0,62}$/.test(event)) {
      issue(context.issues, `hooks.${event}`, 'ignored', '未知的 hooks 字段，已忽略。')
      continue
    }
    if (!Array.isArray(value)) throw new Error(`hook ${event} 的值必须是数组`)
    names.push(event)
    for (const item of value) {
      if (!isRecord(item)) throw new Error(`hook ${event} 的条目必须是对象`)
      if (Array.isArray(item.hooks)) {
        const matcher = hookMatcher(item.matcher)
        for (const handler of item.hooks) {
          if (entries.length >= 64) throw new Error('hook handler 数量超过 64 项上限')
          const parsedHandler = parseHookHandler(context, event, matcher, handler)
          if (parsedHandler) entries.push(parsedHandler)
        }
      } else {
        if (entries.length >= 64) throw new Error('hook handler 数量超过 64 项上限')
        const parsedHandler = parseHookHandler(context, event, hookMatcher(item.matcher), item)
        if (parsedHandler) entries.push(parsedHandler)
      }
    }
  }
  return names
}

const hookSummary = async (context: ParseContext, declared: unknown, defaults: readonly string[]): Promise<PluginHookSummary | undefined> => {
  const files: string[] = []
  const descriptors: unknown[] = []
  const declaredEntries = Array.isArray(declared) ? declared : declared === undefined ? [] : [declared]
  for (const entry of declaredEntries) {
    if (typeof entry === 'string') {
      if (!entry.startsWith('./')) throw new Error('hook 路径必须以 ./ 开头')
      const normalized = entry.slice(2)
      resolveInside(context.root, normalized)
      if (!context.files.has(normalized)) throw new Error(`hook 配置不存在：${normalized}`)
      files.push(normalized)
      descriptors.push(parseJsonFile(await readVerifiedFile(context.root, context.files, normalized), normalized))
    } else if (isRecord(entry)) descriptors.push(entry)
    else throw new Error('hook 声明必须是 ./ 路径或内联对象')
  }
  if (!descriptors.length) {
    const present: string[] = []
    for (const file of defaults) if (await readOptionalVerifiedFile(context.root, context.files, file)) present.push(file)
    if (present.length > 1) {
      issue(context.issues, 'hooks', 'conflict', `hooks 配置位置存在歧义，已跳过：${present.join('、')}；请在 manifest 中显式声明 hooks。`)
      return undefined
    }
    for (const file of present) {
      const content = await readOptionalVerifiedFile(context.root, context.files, file)
      if (content) {
        files.push(file)
        descriptors.push(parseJsonFile(content, file))
      }
    }
  }
  if (!files.length && !descriptors.length) return undefined
  const parsedEntries: PluginHookHandler[] = []
  const events = new Set<string>()
  for (const descriptor of descriptors) parseHookDescriptor(context, descriptor, parsedEntries).forEach((event) => events.add(event))
  const entries = parsedEntries.slice(0, 64)
  return {
    present: true,
    files: [...new Set(files)].slice(0, 16),
    events: [...events].slice(0, 32),
    configHash: createHash('sha256').update(canonicalJson(entries)).digest('hex'),
    entries,
  }
}

const metadataFromRaw = (raw: Record<string, unknown>): Pick<PluginManifest, 'version' | 'description' | 'author' | 'homepage' | 'repository' | 'license' | 'keywords'> => {
  const author = raw.author
  const keywords = raw.keywords
  return {
    version: typeof raw.version === 'string' && raw.version.trim() ? raw.version.trim().slice(0, 80) : '未声明',
    ...(typeof raw.description === 'string' ? { description: raw.description.slice(0, 4000) } : {}),
    ...(isRecord(author) && (typeof author.name === 'string' || typeof author.email === 'string' || typeof author.url === 'string')
      ? {
          author: {
            ...(typeof author.name === 'string' ? { name: author.name.slice(0, 120) } : {}),
            ...(typeof author.email === 'string' ? { email: author.email.slice(0, 320) } : {}),
            ...(typeof author.url === 'string' ? { url: author.url.slice(0, 2048) } : {}),
          },
        }
      : {}),
    ...(typeof raw.homepage === 'string' ? { homepage: raw.homepage.slice(0, 2048) } : {}),
    ...(typeof raw.repository === 'string' ? { repository: raw.repository.slice(0, 2048) } : {}),
    ...(typeof raw.license === 'string' ? { license: raw.license.slice(0, 120) } : {}),
    ...(Array.isArray(keywords) ? { keywords: keywords.filter((value): value is string => typeof value === 'string').slice(0, 25) } : {}),
  }
}

const imageMediaType = (path: string, bytes: Buffer): string | undefined => {
  const lower = path.toLowerCase()
  if (lower.endsWith('.png') && bytes.length >= 8 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png'
  if ((lower.endsWith('.jpg') || lower.endsWith('.jpeg')) && bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (lower.endsWith('.webp') && bytes.length >= 12 && bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') return 'image/webp'
  return undefined
}

const interfaceFromRaw = async (context: ParseContext, raw: unknown): Promise<PluginInterface | undefined> => {
  if (raw === undefined) return undefined
  const parsed = parseDto(PluginInterfaceSchema, raw)
  for (const field of ['composerIconDataUrl', 'logoDataUrl'] as const) {
    if ((raw as Record<string, unknown>)[field] !== undefined) {
      issue(context.issues, `interface.${field}`, 'ignored', '插件包不得直接提供 data URL；仅允许经校验的 ./assets/ 图片路径。')
      delete parsed[field]
    }
  }
  for (const [field, dataField] of [
    ['composerIcon', 'composerIconDataUrl'],
    ['logo', 'logoDataUrl'],
  ] as const) {
    const reference = parsed[field]
    if (reference === undefined) continue
    if (!reference.startsWith('./')) {
      issue(context.issues, `interface.${field}`, 'ignored', '图标/logo 必须是插件根目录内的 ./assets/ 相对路径，远程或绝对地址已忽略。')
      continue
    }
    const normalized = reference.slice(2)
    if (!/^assets\/(?:(?!\.\.?\/|\.\.?$)[A-Za-z0-9._-]+\/)*(?!\.\.?\/|\.\.?$)[A-Za-z0-9._-]+$/.test(normalized)) {
      issue(context.issues, `interface.${field}`, 'ignored', '图标/logo 必须位于插件 assets/ 目录。')
      continue
    }
    const bytes = await readOptionalVerifiedFile(context.root, context.files, normalized, maxInterfaceAssetBytes)
    if (!bytes) {
      issue(context.issues, `interface.${field}`, 'ignored', `图标/logo 文件不存在：${normalized}`)
      continue
    }
    const mediaType = imageMediaType(normalized, bytes)
    if (!mediaType) {
      issue(context.issues, `interface.${field}`, 'ignored', '图标/logo 仅支持 PNG、JPEG 或 WebP 图片，已忽略。')
      continue
    }
    parsed[dataField] = `data:${mediaType};base64,${bytes.toString('base64')}`
  }
  return parsed
}

const parsePortable = async (context: ParseContext, raw: Record<string, unknown>): Promise<ParsedAgentPlugin> => {
  if (raw.$schema !== portablePluginSchema) {
    const declared = typeof raw.$schema === 'string' ? raw.$schema : ''
    if (!declared) throw new Error('plugin.json 缺少 $schema')
    throw new Error(`不支持的 Agent Plugins 版本：${declared}`)
  }
  if (typeof raw.name !== 'string' || !pluginNamePattern.test(raw.name) || raw.name.length > 64) throw new Error('plugin.json 的 name 不符合 Agent Plugins 规范')
  const name = raw.name
  const issues: PluginCompatibilityIssue[] = []
  context.issues = issues
  const extensions = raw.extensions === undefined ? {} : raw.extensions
  if (!isRecord(extensions)) throw new Error('plugin.json 的 extensions 必须是对象')
  const inlineOpenai = extensions['com.openai']
  if (inlineOpenai !== undefined && !isRecord(inlineOpenai)) throw new Error('extensions.com.openai 必须是对象')
  let openai: Record<string, unknown> = inlineOpenai ?? {}
  let usedFallback = false
  if (inlineOpenai === undefined) {
    const legacyContent = await readOptionalVerifiedFile(context.root, context.files, '.codex-plugin/plugin.json')
    if (legacyContent) {
      const legacy = parseJsonFile(legacyContent, '.codex-plugin/plugin.json')
      if (!isRecord(legacy)) throw new Error('.codex-plugin/plugin.json 必须是对象')
      openai = legacy
      usedFallback = true
    }
  } else {
    const legacyContent = await readOptionalVerifiedFile(context.root, context.files, '.codex-plugin/plugin.json')
    if (legacyContent) issue(issues, 'manifest', 'ignored', '根 plugin.json 已提供 extensions.com.openai，忽略 .codex-plugin/plugin.json。')
  }
  const portableKeys = new Set(['$schema', 'name', 'version', 'description', 'author', 'homepage', 'repository', 'license', 'keywords', 'extensions'])
  Object.keys(raw)
    .filter((key) => !portableKeys.has(key))
    .forEach((key) => issue(issues, `manifest.${key}`, 'ignored', '未知的 portable manifest 字段，已忽略。'))
  if (context.files.has('.app.json')) issue(issues, 'apps', 'ignored', '.app.json 注册映射在 Twilight 中不可用，已忽略。')
  const skills = await parseSkillFiles(context, ['skills'])
  const mcpContent = await readOptionalVerifiedFile(context.root, context.files, 'mcp.json')
  const mcpServers = mcpContent ? await parseMcpServers(context, parseJsonFile(mcpContent, 'mcp.json'), 'mcp.json', true, false) : []
  if (mcpContent && skills.length === 0 && mcpServers.length === 0 && !('hooks' in openai)) issue(issues, 'mcp.json', 'ignored', 'mcp.json 未提供可用 server。')
  const hooks = await hookSummary(context, openai.hooks, ['hooks.json', 'hooks/hooks.json'])
  if (openai.apps !== undefined) issue(issues, 'apps', 'ignored', 'ChatGPT apps 注册映射在 Twilight 中不可用，已忽略。')
  if (openai.browserExtensions !== undefined) issue(issues, 'browser-extensions', 'unsupported', '浏览器扩展在 Twilight 中不支持。')
  if (openai.onboardingSkill !== undefined && typeof openai.onboardingSkill !== 'string') issue(issues, 'onboardingSkill', 'ignored', 'onboardingSkill 字段无效，已忽略。')
  const parsedInterface = await interfaceFromRaw(context, openai.interface)
  const compatibility = [...issues]
  const manifest: PluginManifest = {
    manifestVersion: 2,
    id: name,
    name,
    ...metadataFromRaw(raw),
    format: 'portable',
    skills: skills.map((skill) => skill.name),
    ...(mcpServers.length ? { mcpServers } : {}),
    ...(hooks ? { hooks } : {}),
    ...(parsedInterface ? { interface: parsedInterface } : {}),
    ...(compatibility.length ? { compatibility } : {}),
    ...(usedFallback ? { legacy: true } : {}),
  }
  return { manifest, skills, mcpServers }
}

const parseLegacyCodex = async (context: ParseContext, raw: Record<string, unknown>): Promise<ParsedAgentPlugin> => {
  if (typeof raw.name !== 'string' || !pluginNamePattern.test(raw.name) || raw.name.length > 64) throw new Error('.codex-plugin/plugin.json 的 name 无效')
  const name = raw.name
  const issues: PluginCompatibilityIssue[] = []
  context.issues = issues
  const skillPaths: string[] = []
  const rawSkills = raw.skills
  if (typeof rawSkills === 'string') skillPaths.push(rawSkills)
  else if (Array.isArray(rawSkills))
    rawSkills.forEach((entry) => {
      if (typeof entry !== 'string') throw new Error('skills 必须是路径字符串或数组')
      skillPaths.push(entry)
    })
  else if (rawSkills === undefined && [...context.files.keys()].some((path) => path.startsWith('skills/'))) skillPaths.push('./skills/')
  else if (rawSkills !== undefined) throw new Error('skills 必须是路径字符串或数组')
  const normalizedSkillDirs = skillPaths.map((path) => {
    if (!path.startsWith('./')) throw new Error('skills 路径必须以 ./ 开头')
    const normalized = path.replace(/\/$/, '').slice(2)
    resolveInside(context.root, normalized)
    return normalized
  })
  const skills = await parseSkillFiles(context, normalizedSkillDirs)
  let mcpServers: PluginMcpServer[] = []
  if (typeof raw.mcpServers === 'string') {
    if (!raw.mcpServers.startsWith('./')) throw new Error('mcpServers 路径必须以 ./ 开头')
    const path = raw.mcpServers.slice(2)
    resolveInside(context.root, path)
    const content = await readVerifiedFile(context.root, context.files, path)
    mcpServers = await parseMcpServers(context, parseJsonFile(content, path), path, false, true)
  } else if (isRecord(raw.mcpServers)) {
    const inline = isRecord(raw.mcpServers.mcpServers) || isRecord(raw.mcpServers.mcp_servers) ? raw.mcpServers : { mcpServers: raw.mcpServers }
    mcpServers = await parseMcpServers(context, inline, 'mcpServers', false, true)
  } else if (raw.mcpServers === undefined) {
    const content = await readOptionalVerifiedFile(context.root, context.files, '.mcp.json')
    if (content) mcpServers = await parseMcpServers(context, parseJsonFile(content, '.mcp.json'), '.mcp.json', false, true)
  } else if (raw.mcpServers !== undefined) throw new Error('mcpServers 必须是指向 .mcp.json 的路径')
  const hooks = await hookSummary(context, raw.hooks, ['hooks/hooks.json', 'hooks.json'])
  if (raw.apps !== undefined) issue(issues, 'apps', 'ignored', 'ChatGPT apps 注册映射在 Twilight 中不可用，已忽略。')
  if (raw.browserExtensions !== undefined) issue(issues, 'browser-extensions', 'unsupported', '浏览器扩展在 Twilight 中不支持。')
  const parsedInterface = await interfaceFromRaw(context, raw.interface)
  const compatibility = [...issues]
  const manifest: PluginManifest = {
    manifestVersion: 2,
    id: name,
    name,
    ...metadataFromRaw(raw),
    format: 'legacy-codex',
    skills: skills.map((skill) => skill.name),
    ...(mcpServers.length ? { mcpServers } : {}),
    ...(hooks ? { hooks } : {}),
    ...(parsedInterface ? { interface: parsedInterface } : {}),
    ...(compatibility.length ? { compatibility } : {}),
    legacy: true,
  }
  return { manifest, skills, mcpServers }
}

/** Parse one verified local package snapshot without trusting renderer input. */
export const inspectLocalAgentPlugin = async (inputRoot: string, signal?: AbortSignal): Promise<InspectedAgentPlugin> => {
  const root = await realpathIfExists(inputRoot)
  const tree: LocalPackageTree = await readLocalPackageTree(root, signal)
  if (tree.files.size === 0) throw new Error('插件目录为空')
  const files = tree.files
  const context: ParseContext = { root, files, issues: [] }
  const rootManifest = await readOptionalVerifiedFile(root, files, 'plugin.json')
  if (rootManifest) {
    const raw = parseJsonFile(rootManifest, 'plugin.json')
    if (!isRecord(raw)) throw new Error('plugin.json 必须是对象')
    const parsed = await parsePortable(context, raw)
    return { root, digest: tree.digest, files, parsed }
  }
  const legacyContent = await readOptionalVerifiedFile(root, files, '.codex-plugin/plugin.json')
  if (legacyContent) {
    const raw = parseJsonFile(legacyContent, '.codex-plugin/plugin.json')
    if (!isRecord(raw)) throw new Error('.codex-plugin/plugin.json 必须是对象')
    const parsed = await parseLegacyCodex(context, raw)
    return { root, digest: tree.digest, files, parsed }
  }
  const packageContent = await readOptionalVerifiedFile(root, files, 'package.json')
  if (packageContent) {
    const pkg = parseJsonFile(packageContent, 'package.json')
    if (isRecord(pkg) && pkg.twilight !== undefined) throw new Error('旧版 Twilight 插件不再支持；请卸载并迁移该插件。')
  }
  throw new Error('未找到 plugin.json 或 .codex-plugin/plugin.json')
}

const realpathIfExists = async (path: string): Promise<string> => {
  const { realpath } = await import('node:fs/promises')
  try {
    return await realpath(path)
  } catch {
    throw new Error('插件来源目录不存在或不可访问')
  }
}

/** Copy the inspected bytes into an immutable cache directory after re-verifying every hash. */
export const materializeAgentPlugin = async (
  root: string,
  expectedDigest: string,
  files: ReadonlyMap<string, LocalPackageFile>,
  targetDirectory: string,
  cacheRoot: string,
  signal?: AbortSignal,
): Promise<void> => {
  const current = await readLocalPackageTree(root, signal)
  if (current.digest !== expectedDigest || current.files.size !== files.size) throw new Error('Plugin package changed during inspection; refresh and retry')
  const targetStat = await lstat(targetDirectory).catch((error: unknown): null => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
    throw error
  })
  if (targetStat) {
    if (!targetStat.isDirectory() || targetStat.isSymbolicLink()) throw new Error('缓存目标不是普通目录；拒绝复用')
    const existing = await readLocalPackageTree(targetDirectory)
    if (existing.digest !== expectedDigest || existing.files.size !== files.size) throw new Error('缓存目标已存在但内容摘要不一致；拒绝覆盖不可变快照')
    return
  }
  const staging = join(cacheRoot, '.staging', randomUUID())
  await mkdir(staging, { recursive: true, mode: 0o700 })
  let total = 0
  try {
    for (const [path, file] of [...files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      signal?.throwIfAborted()
      const expected = current.files.get(path)
      if (!expected || expected.hash !== file.hash || expected.mode !== file.mode) throw new Error('Plugin package changed during inspection; refresh and retry')
      const read = await readPackageEntry(join(root, ...path.split('/')), maxPackageBytes - total, true, signal)
      if (read.hash !== file.hash || read.mode !== file.mode || !read.content) throw new Error('Plugin package changed during inspection; refresh and retry')
      total += read.bytes
      if (total > maxPackageBytes) throw new Error('插件包超过 128 MiB 上限')
      const target = resolveInside(staging, path)
      await mkdir(dirname(target), { recursive: true, mode: 0o700 })
      await writeFile(target, read.content, { mode: file.mode & 0o777 })
      await chmod(target, file.mode & 0o777)
    }
    await mkdir(dirname(targetDirectory), { recursive: true, mode: 0o700 })
    await rename(staging, targetDirectory)
  } finally {
    await rm(staging, { recursive: true, force: true }).catch((): void => {})
  }
}

const safeCacheSegment = (value: string, fallback: string, pattern: RegExp, maxLength: number): string => {
  const sanitized = value.replace(pattern, '_').slice(0, maxLength)
  if (!sanitized) return fallback
  if (/^\.+$/.test(sanitized)) return sanitized.replace(/\./g, '_')
  return sanitized.replace(/^\.+/, (dots) => '_'.repeat(dots.length))
}

/** Cache layout follows marketplace/plugin/version, with the content digest used when no version is declared. */
export const pluginCacheTarget = (directory: string, marketplace: string, name: string, version: string, digest: string): string => {
  const safeMarket = safeCacheSegment(marketplace, 'local', /[^a-zA-Z0-9._-]/g, 64)
  const safeName = safeCacheSegment(name, 'plugin', /[^a-zA-Z0-9._-]/g, 64)
  const safeVersion = version && version !== '未声明' ? safeCacheSegment(version, 'unversioned', /[^a-zA-Z0-9._+-]/g, 80) : 'unversioned'
  return join(directory, 'plugins', 'cache', safeMarket, safeName, safeVersion, digest.slice(0, 16))
}

export const pluginDataDirectory = (directory: string, pluginId: string): string => join(directory, 'plugins', 'data', createHash('sha256').update(pluginId).digest('hex').slice(0, 24))

const substitute = (value: string, root: string, data: string): string => value.replaceAll('${PLUGIN_ROOT}', root).replaceAll('${PLUGIN_DATA}', data)

/** Deterministic host-owned secret reference for a user-configured plugin MCP env/header key. */
export const pluginMcpSecretRef = (pluginId: string, serverName: string, key: string): string =>
  `plugin_${createHash('sha256').update(`${pluginId}\0${serverName}\0${key}`).digest('hex').slice(0, 40)}`

/** Convert a packaged MCP definition into the host's bound server model without inspecting any secret naming convention. */
export const bindPluginMcpServer = (
  server: PluginMcpServer,
  pluginRoot: string,
  dataDirectory: string,
  secretBindings: Readonly<Record<string, string>> = {},
): import('@workspace/shared/capabilities').McpServer => {
  const root = resolve(pluginRoot)
  const data = resolve(dataDirectory)
  const boundCwd = (cwd: string | undefined): string => {
    if (!cwd) return root
    if (!validPluginCwd(cwd)) throw new Error('MCP cwd 超出插件目录')
    if (cwd === '${PLUGIN_ROOT}' || cwd === './') return root
    if (cwd === '${PLUGIN_DATA}') return data
    if (cwd.startsWith('${PLUGIN_DATA}/') || cwd.startsWith('${PLUGIN_DATA}\\')) return physicalContainedPath(data, resolve(data, cwd.slice('${PLUGIN_DATA}'.length + 1)), 'MCP cwd')
    if (cwd.startsWith('${PLUGIN_ROOT}/') || cwd.startsWith('${PLUGIN_ROOT}\\')) return physicalContainedPath(root, resolve(root, cwd.slice('${PLUGIN_ROOT}'.length + 1)), 'MCP cwd')
    return physicalContainedPath(root, resolve(root, cwd.replace(/^\.\//, '')), 'MCP cwd')
  }
  if (server.transport === 'stdio') {
    const bind = (values: Record<string, string>): Record<string, { value: string } | { secretRef: string }> =>
      Object.fromEntries(Object.entries(values).map(([key, value]) => [key, secretBindings[key] ? { secretRef: secretBindings[key]! } : { value: substitute(value, root, data) }]))
    return {
      serverName: server.serverName,
      enabled: true,
      transport: 'stdio',
      command: substitute(server.command ?? '', root, data),
      args: (server.args ?? []).map((arg) => substitute(arg, root, data)),
      env: {
        ...bind(server.env ?? {}),
        PLUGIN_ROOT: { value: root },
        PLUGIN_DATA: { value: data },
        CLAUDE_PLUGIN_ROOT: { value: root },
        CLAUDE_PLUGIN_DATA: { value: data },
      },
      cwd: boundCwd(server.cwd),
    }
  }
  return {
    serverName: server.serverName,
    enabled: true,
    transport: 'streamable-http',
    url: substitute(server.url ?? '', root, data),
    headers: Object.fromEntries(
      Object.entries(server.headers ?? {}).map(([key, value]) => [key, secretBindings[key] ? { secretRef: secretBindings[key]! } : { value: substitute(value, root, data) }]),
    ),
    ...(server.oauth ? { oauth: server.oauth } : {}),
  }
}
