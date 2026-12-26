/**
 * Module: extensions/plugins/plugin-hooks
 * Responsibility: bounded plugin hook parsing support, trust matching and isolated command/MCP hook execution.
 * Boundary: hooks run only when enabled plugin trust matches content digest and normalized config; execution never grants approval.
 */
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { PluginHookHandler, PluginManifest, PluginRecord } from '@workspace/shared/capabilities'
import { canonicalJson, parseDto, snapshotJsonValue } from '@workspace/shared/common'
import type { TSchema } from 'typebox'

export type PluginHookEventName =
  | 'SessionStart'
  | 'SessionEnd'
  | 'UserPromptSubmit'
  | 'PreToolUse'
  | 'PostToolUse'
  | 'PermissionRequest'
  | 'Stop'
  | 'Interrupt'
  | 'PreCompact'
  | 'PostCompact'
  | 'SubagentStart'
  | 'SubagentStop'
  | 'PreModelRequest'
  | 'PostModelRequest'

export interface PluginHookHookInput {
  hook_event_name: PluginHookEventName
  session_id: string
  cwd: string
  [key: string]: unknown
}

export interface PluginHookMcpResult {
  texts: string[]
  isError: boolean
}

export interface PluginHookTarget {
  pluginId: string
  root: string
  dataDirectory: string
  entries: readonly PluginHookHandler[]
  callMcpTool?: (serverName: string, toolName: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<PluginHookMcpResult>
}

export interface PluginHookDiagnostic {
  pluginId: string
  event: PluginHookEventName
  at: number
  message: string
}

/** Typed prompt-hook rejection so model admission can block one request without latching the broker fatal state. */
export class PluginHookError extends Error {
  readonly code = 'PLUGIN_HOOK_DENIED'
  constructor(message: string) {
    super(message)
    this.name = 'PluginHookError'
  }
}

export interface PluginHookOutcome {
  additionalContext: string[]
  deniedReason?: string | undefined
  continueReason?: string | undefined
  updatedInput?: unknown
  diagnostics: string[]
  diagnosticEntries: PluginHookDiagnostic[]
  executed: number
}

/** Per-manager hook ownership; aborting one scope never affects another Profile manager. */
export interface PluginHookRuntimeScope {
  trackBackground: (pluginId: string, controller: AbortController) => (() => void) | undefined
  trackForeground: (pluginId: string, controller: AbortController) => () => void
  abortPlugin: (pluginId: string) => void
  abortAll: () => void
}

export interface RunPluginHooksOptions {
  event: PluginHookEventName
  input: Record<string, unknown>
  targets: readonly PluginHookTarget[]
  signal: AbortSignal
  scope: PluginHookRuntimeScope
  onBackgroundDiagnostic?: (diagnostic: PluginHookDiagnostic) => void
}

const maxHookOutputBytes = 256 * 1024
const maxSpillBytes = 4 * 1024 * 1024
const maxSpillFiles = 8
const maxSpillTotalBytes = 16 * 1024 * 1024
const maxContextChars = 32768
const maxTotalContextChars = 65536
const maxTemplateDepth = 8
const maxTemplateBytes = 65536
const maxMatcherInput = 264

/** Compute trust and record-validity hashes from normalized hook entries. */
export const pluginHookConfigHash = (entries: readonly PluginHookHandler[]): string => createHash('sha256').update(canonicalJson(entries)).digest('hex')

export const manifestHookHash = (manifest: PluginManifest): string | undefined => {
  if (!manifest.hooks?.entries) return manifest.hooks?.configHash
  const computed = pluginHookConfigHash(manifest.hooks.entries)
  if (manifest.hooks.configHash && manifest.hooks.configHash !== computed) return undefined
  return computed
}

export const isPluginHookTrustCurrent = (record: PluginRecord): boolean => {
  const configHash = manifestHookHash(record.manifest)
  return (
    !!record.enabled &&
    record.compatible &&
    !!record.manifest.hooks?.entries?.length &&
    !!record.contentDigest &&
    !!configHash &&
    record.hookTrust?.digest === record.contentDigest &&
    record.hookTrust.configHash === configHash
  )
}

const spillQueues = new WeakMap<PluginHookRuntimeScope, { tail: Promise<void> }>()

/** Create an isolated hook scope for one plugin manager. */
export const createHookRuntimeScope = (): PluginHookRuntimeScope => {
  const backgrounds = new Map<string, Set<AbortController>>()
  const foregrounds = new Map<string, Set<AbortController>>()
  const remove = (map: Map<string, Set<AbortController>>, id: string, set: Set<AbortController>, controller: AbortController): void => {
    set.delete(controller)
    if (!set.size && map.get(id) === set) map.delete(id)
  }
  const abort = (ids: readonly string[]): void => {
    for (const id of ids) {
      for (const map of [backgrounds, foregrounds]) {
        const set = map.get(id)
        if (!set) continue
        for (const controller of set) controller.abort(new Error('Plugin hook task cancelled'))
        if (map.get(id) === set) map.delete(id)
      }
    }
  }
  const scope: PluginHookRuntimeScope = {
    trackBackground: (pluginId, controller) => {
      const set = backgrounds.get(pluginId) ?? new Set<AbortController>()
      if (set.size >= 32) return undefined
      set.add(controller)
      backgrounds.set(pluginId, set)
      return (): void => remove(backgrounds, pluginId, set, controller)
    },
    trackForeground: (pluginId, controller) => {
      const set = foregrounds.get(pluginId) ?? new Set<AbortController>()
      set.add(controller)
      foregrounds.set(pluginId, set)
      return (): void => remove(foregrounds, pluginId, set, controller)
    },
    abortPlugin: (pluginId) => abort([pluginId]),
    abortAll: () => abort([...new Set([...backgrounds.keys(), ...foregrounds.keys()])]),
  }
  spillQueues.set(scope, { tail: Promise.resolve() })
  return scope
}

export const hookCommandFor = (handler: PluginHookHandler, platform: string = process.platform): { command: string; args: readonly string[] } => {
  if (handler.type === 'command') {
    if (platform === 'win32' && handler.commandWindows) return { command: handler.commandWindows.command, args: handler.commandWindows.args ?? [] }
    return { command: handler.command ?? '', args: handler.args ?? [] }
  }
  return { command: '', args: [] }
}

const expandPath = (value: string, root: string, dataDirectory: string): string =>
  value.replaceAll('${PLUGIN_ROOT}', root).replaceAll('${PLUGIN_DATA}', dataDirectory).replaceAll('${CLAUDE_PLUGIN_ROOT}', root).replaceAll('${CLAUDE_PLUGIN_DATA}', dataDirectory)

const containedRelative = (rel: string): boolean => !!rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith(sep) && !isAbsolute(rel) && !/^[A-Za-z]:/.test(rel)

const containedExecutable = async (root: string, value: string): Promise<string> => {
  if (/^[A-Za-z]:/.test(value) || value.startsWith('/') || value.startsWith('\\')) throw new Error('hook command 不得使用根外绝对或跨盘路径')
  const realRoot = await realpath(root)
  const lexical = resolve(realRoot, value)
  const rel = relative(realRoot, lexical)
  if (!containedRelative(rel)) throw new Error('hook command 超出插件根目录')
  const target = await realpath(lexical).catch((): never => {
    throw new Error('hook command 不存在')
  })
  if (!containedRelative(relative(realRoot, target))) throw new Error('hook command 超出插件根目录')
  return target
}

const shellOperators = new Set(['|', '&', ';', '<', '>', '(', ')', '`'])

const tokenizeHookCommand = (command: string): string[] => {
  const tokens: string[] = []
  let token = ''
  let quote: '"' | "'" | undefined
  let active = false
  for (let index = 0; index < command.length; index++) {
    const char = command[index]!
    if (char === '\n' || char === '\r') throw new Error('hook command 不得包含换行或 shell 运算符')
    if (quote) {
      if (char === quote) {
        quote = undefined
        continue
      }
      if (quote === '"' && char === '\\') {
        const next = command[++index]
        if (next === undefined) throw new Error('hook command 引号未闭合')
        token += next
        continue
      }
      token += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      active = true
      continue
    }
    if (shellOperators.has(char)) throw new Error('hook command 仅支持可执行文件与参数，不支持 shell 运算符')
    if (char === '\\') {
      const next = command[++index]
      if (next === undefined) throw new Error('hook command 转义无效')
      token += next
      active = true
      continue
    }
    if (/\s/.test(char)) {
      if (active) {
        tokens.push(token)
        token = ''
        active = false
      }
      continue
    }
    token += char
    active = true
  }
  if (quote) throw new Error('hook command 引号未闭合')
  if (active) tokens.push(token)
  if (!tokens.length) throw new Error('hook command 为空')
  if (tokens.length > 129) throw new Error('hook command 参数超过上限')
  return tokens
}

const resolveHookCommand = async (command: string, args: readonly string[], root: string, dataDirectory: string): Promise<{ executable: string; args: string[] }> => {
  const tokens = args.length === 0 && /[\s"']/.test(command) ? tokenizeHookCommand(command) : [command]
  const commandToken = tokens[0]!
  const allArgs = [...tokens.slice(1), ...args]
  const expandedCommand = expandPath(commandToken, root, dataDirectory)
  if (expandedCommand.includes('\0') || allArgs.some((arg) => arg.includes('\0'))) throw new Error('hook command 包含非法字符')
  const expandedArgs = allArgs.map((arg) => expandPath(arg, root, dataDirectory))
  if (commandToken.startsWith('./') || commandToken.startsWith('.\\')) {
    const relativeCommand = commandToken.replace(/^\.\//, '').replace(/^\.\\/, '')
    return { executable: await containedExecutable(root, relativeCommand), args: expandedArgs }
  }
  if (/^\$\{(?:PLUGIN_ROOT|CLAUDE_PLUGIN_ROOT)\}(?:[\\/]|$)/.test(commandToken)) {
    const token = commandToken.startsWith('${PLUGIN_ROOT}') ? '${PLUGIN_ROOT}' : '${CLAUDE_PLUGIN_ROOT}'
    const rest = commandToken.slice(token.length).replace(/^[\\/]/, '')
    return { executable: await containedExecutable(root, rest), args: expandedArgs }
  }
  if (/^[A-Za-z]:(?![\\/])/.test(expandedCommand)) throw new Error('hook command 不得使用跨盘相对路径')
  // Relative path-like commands (including ../ escapes) resolve inside the plugin root or fail.
  if (commandToken.includes('/') || commandToken.includes('\\') || commandToken === '..' || commandToken.includes('../') || commandToken.includes('..\\')) {
    if (isAbsolute(expandedCommand) || /^[A-Za-z]:[\\/]/.test(expandedCommand)) return { executable: expandedCommand, args: expandedArgs }
    return { executable: await containedExecutable(root, commandToken), args: expandedArgs }
  }
  return { executable: expandedCommand, args: expandedArgs }
}

const pruneHookSpillDirectory = async (directory: string, incomingBytes: number): Promise<void> => {
  const entries = await readdir(directory, { withFileTypes: true }).catch((): [] => [])
  const files = await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(async (entry) => {
        const path = join(directory, entry.name)
        const info = await stat(path).catch(() => null)
        return info ? { path, mtime: info.mtimeMs, size: info.size } : null
      }),
  )
  const existing = files.filter((file): file is { path: string; mtime: number; size: number } => file !== null).sort((a, b) => b.mtime - a.mtime)
  let count = 1
  let total = incomingBytes
  for (const file of existing) {
    if (count < maxSpillFiles && total + file.size <= maxSpillTotalBytes) {
      count++
      total += file.size
    } else await rm(file.path, { force: true }).catch((): void => {})
  }
}

const writeHookSpillFile = (scope: PluginHookRuntimeScope, directory: string, fileName: string, payload: Buffer): Promise<void> => {
  const queue = spillQueues.get(scope)
  if (!queue) throw new Error('Hook runtime scope is not initialized')
  const work = queue.tail.then(async (): Promise<void> => {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await pruneHookSpillDirectory(directory, payload.byteLength)
    await writeFile(join(directory, fileName), payload, { mode: 0o600 })
  })
  queue.tail = work.catch((): void => {})
  return work
}

const hookProcessEnvironment = (dataDirectory: string): NodeJS.ProcessEnv => {
  const env = process.env
  const path = env['PATH'] ?? env['Path'] ?? (process.platform === 'win32' ? `${env['SystemRoot'] ?? 'C:\\Windows'}\\System32;C:\\Windows` : '/usr/bin:/bin')
  return {
    PATH: path,
    HOME: dataDirectory,
    USERPROFILE: dataDirectory,
    ...(process.platform === 'win32'
      ? {
          Path: path,
          SystemRoot: env['SystemRoot'] ?? 'C:\\Windows',
          WINDIR: env['WINDIR'] ?? env['SystemRoot'] ?? 'C:\\Windows',
          COMSPEC: env['COMSPEC'] ?? 'C:\\Windows\\System32\\cmd.exe',
          PATHEXT: env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD',
        }
      : {
          LANG: env['LANG'] ?? 'C.UTF-8',
          LC_ALL: env['LC_ALL'] ?? 'C.UTF-8',
        }),
    ...(env['TMPDIR'] ? { TMPDIR: env['TMPDIR'] } : {}),
    ...(env['TEMP'] ? { TEMP: env['TEMP'] } : {}),
    ...(env['TMP'] ? { TMP: env['TMP'] } : {}),
  }
}

const abortError = (signal: AbortSignal): Error => (signal.reason instanceof Error ? signal.reason : new Error('Hook 执行已取消'))

const runCommand = async (input: {
  command: string
  args: readonly string[]
  root: string
  dataDirectory: string
  payload: string
  timeoutMs: number
  signal: AbortSignal
  scope: PluginHookRuntimeScope
}): Promise<{ ok: true; stdout: string } | { ok: false; reason: string }> => {
  input.signal.throwIfAborted()
  const resolved = await resolveHookCommand(input.command, input.args, input.root, input.dataDirectory)
  input.signal.throwIfAborted()
  return await new Promise((resolvePromise, rejectPromise) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let overflow = false
    let spillOverflow = false
    let spill = ''
    const spillName = `${randomUUID()}.json`
    const detached = process.platform !== 'win32'
    const child = spawn(resolved.executable, resolved.args, {
      cwd: input.root,
      shell: false,
      detached,
      env: {
        ...hookProcessEnvironment(input.dataDirectory),
        PLUGIN_ROOT: input.root,
        PLUGIN_DATA: input.dataDirectory,
        CLAUDE_PLUGIN_ROOT: input.root,
        CLAUDE_PLUGIN_DATA: input.dataDirectory,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const finish = (result: { ok: true; stdout: string } | { ok: false; reason: string }): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      input.signal.removeEventListener('abort', onAbort)
      resolvePromise(result)
    }
    const killGroup = (): void => {
      const pid = child.pid
      if (!pid) return
      if (process.platform === 'win32') {
        const taskkill = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
        taskkill.on('error', (): void => {
          if (!child.killed) child.kill('SIGKILL')
        })
        return
      }
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {
        if (!child.killed) child.kill('SIGKILL')
      }
    }
    const kill = (): void => {
      if (!child.killed) child.kill('SIGKILL')
      killGroup()
    }
    const timer = setTimeout(() => {
      kill()
      finish({ ok: false, reason: 'hook 执行超时，已跳过阻断决定。' })
    }, input.timeoutMs)
    const onAbort = (): void => {
      kill()
      if (!settled) {
        settled = true
        clearTimeout(timer)
        rejectPromise(abortError(input.signal))
      }
    }
    input.signal.addEventListener('abort', onAbort, { once: true })
    child.stdout.on('data', (chunk: Buffer) => {
      if (!overflow) {
        if (Buffer.byteLength(stdout) + chunk.byteLength <= maxHookOutputBytes) {
          stdout += chunk.toString('utf8')
          return
        }
        overflow = true
        spill = stdout + chunk.toString('utf8')
        stdout = ''
        if (Buffer.byteLength(spill) > maxSpillBytes) {
          spillOverflow = true
          kill()
        }
        return
      }
      if (Buffer.byteLength(spill) + chunk.byteLength > maxSpillBytes) {
        spillOverflow = true
        kill()
        return
      }
      spill += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (Buffer.byteLength(stderr) + chunk.byteLength <= 8192) stderr += chunk.toString('utf8')
    })
    child.on('error', (error: unknown) => {
      finish({ ok: false, reason: `hook 启动失败：${error instanceof Error ? error.message : '未知错误'}`.slice(0, 500) })
    })
    child.on('close', (code: number | null) => {
      if (process.platform !== 'win32' && child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          // The process group is already gone; nothing to reap.
        }
      }
      if (input.signal.aborted) {
        finish({ ok: false, reason: 'hook 已取消。' })
        return
      }
      if (overflow) {
        const reasonText = spillOverflow ? 'hook 输出超过 4 MiB 上限，已跳过。' : 'hook 输出超过 256 KiB 限制，已跳过阻断决定。'
        if (spillOverflow) {
          finish({ ok: false, reason: reasonText })
          return
        }
        if (settled) return
        settled = true
        clearTimeout(timer)
        input.signal.removeEventListener('abort', onAbort)
        void (async (): Promise<void> => {
          try {
            const directory = join(input.dataDirectory, 'hook-spill')
            const payload = Buffer.from(spill, 'utf8').subarray(0, maxSpillBytes)
            await writeHookSpillFile(input.scope, directory, spillName, payload)
            resolvePromise({ ok: false, reason: `${reasonText} 完整输出已写入 PLUGIN_DATA/hook-spill/${spillName}` })
          } catch {
            resolvePromise({ ok: false, reason: reasonText })
          }
        })()
        return
      }
      if (code !== 0) finish({ ok: false, reason: `hook 进程退出码 ${code ?? 'unknown'}${stderr.trim() ? `：${stderr.trim().slice(0, 300)}` : ''}` })
      else finish({ ok: true, stdout })
    })
    child.stdin.on('error', (): void => {})
    child.stdin.end(input.payload)
  })
}

const hookToolAliases = (toolName: string): string[] => {
  if (toolName === 'bash' || toolName === 'pwsh') return [...new Set([toolName, 'Bash'])]
  if (toolName === 'write' || toolName === 'edit') return [toolName, 'apply_patch', 'Edit', 'Write']
  if (toolName === 'spawn_agent') return [toolName, 'Agent']
  return [toolName]
}

const matcherMatches = (matcher: string | undefined, input: PluginHookHookInput): boolean => {
  if (!matcher) return true
  if (input.tool_name === undefined) return true
  const toolName = typeof input.tool_name === 'string' ? input.tool_name : ''
  const names = new Set([
    toolName,
    ...hookToolAliases(toolName).slice(0, 8),
    ...(Array.isArray(input.tool_aliases) ? input.tool_aliases.filter((value): value is string => typeof value === 'string' && value.length <= 128) : []),
  ])
  const regex = new RegExp(matcher)
  return [...names].some((name) => name.length <= maxMatcherInput && regex.test(name))
}

const toolInputForHook = (toolName: string, args: unknown): unknown => {
  const value = snapshotJsonValue(args)
  if ((toolName === 'bash' || toolName === 'pwsh') && value && typeof value === 'object' && !Array.isArray(value) && 'command' in value) return value
  return value
}

export const hookToolAliasesFor = hookToolAliases

const parseHookOutput = (
  event: PluginHookEventName,
  stdout: string,
  report: (message: string) => void,
): Pick<PluginHookOutcome, 'additionalContext' | 'deniedReason' | 'continueReason' | 'updatedInput'> => {
  const trimmed = stdout.trim()
  if (!trimmed) return { additionalContext: [] }
  let raw: unknown
  try {
    raw = JSON.parse(trimmed)
  } catch {
    report(`hook 输出不是有效 JSON，按 fail-open 跳过：${trimmed.slice(0, 200)}`)
    return { additionalContext: [] }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    report('hook 输出必须是 JSON 对象；已忽略。')
    return { additionalContext: [] }
  }
  const value = raw as Record<string, unknown>
  const contextValue = value.additional_context ?? value.additionalContext
  const additionalContext: string[] = []
  if (typeof contextValue === 'string' && contextValue.trim()) additionalContext.push(contextValue.trim().slice(0, maxContextChars))
  else if (contextValue !== undefined) report('hook additional_context 必须是字符串；已忽略。')
  const decision = value.decision
  const reasonText = typeof value.reason === 'string' && value.reason.trim() ? value.reason.trim().slice(0, 2000) : ''
  if (event === 'Stop') {
    if (decision === 'block' || decision === 'continue') return { additionalContext, continueReason: reasonText || '插件 Stop Hook 要求继续完成当前任务。' }
    if (decision !== undefined && decision !== 'allow') report('Stop hook 仅支持 continue/block 决定，已忽略。')
    return { additionalContext }
  }
  if ((event === 'PreToolUse' || event === 'PermissionRequest' || event === 'UserPromptSubmit') && (decision === 'deny' || decision === 'block')) {
    return { additionalContext, deniedReason: reasonText || '插件 hook 拒绝了该操作。', ...(event === 'PreToolUse' && value.updatedInput !== undefined ? { updatedInput: value.updatedInput } : {}) }
  }
  if (event === 'PreToolUse' && value.updatedInput !== undefined) {
    return { additionalContext, updatedInput: value.updatedInput }
  }
  if (decision !== undefined && decision !== 'allow' && decision !== 'continue') report('hook decision 无效或当前事件不支持；已忽略。')
  return { additionalContext }
}

const forbiddenTemplateKeys = new Set(['__proto__', 'constructor', 'prototype'])

const templateValue = (input: Record<string, unknown>, path: string): unknown => {
  const parts = path.split('.')
  if (!parts.length || parts.some((part) => !part || forbiddenTemplateKeys.has(part))) throw new Error(`hook 模板字段无效：${path}`)
  let current: unknown = input
  for (const part of parts) {
    if (!current || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, part)) throw new Error(`hook 模板字段不存在：${path}`)
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

const expandTemplateValue = (value: unknown, input: Record<string, unknown>, depth: number): unknown => {
  if (depth > maxTemplateDepth) throw new Error('hook 模板嵌套超过上限')
  if (typeof value === 'string') {
    const exact = /^\$\{([A-Za-z0-9_.-]+)\}$/.exec(value)
    if (exact) return snapshotJsonValue(templateValue(input, exact[1]!))
    return value.replace(/\$\{([A-Za-z0-9_.-]+)\}/g, (_match, path: string) => {
      const found = templateValue(input, path)
      return typeof found === 'string' || typeof found === 'number' || typeof found === 'boolean' ? String(found) : canonicalJson(found)
    })
  }
  if (Array.isArray(value)) return value.slice(0, 128).map((item) => expandTemplateValue(item, input, depth + 1))
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .slice(0, 128)
        .map(([key, item]) => {
          if (forbiddenTemplateKeys.has(key)) throw new Error(`hook 模板字段无效：${key}`)
          return [key, expandTemplateValue(item, input, depth + 1)]
        }),
    )
  }
  return value
}

export const expandHookTemplate = (value: unknown, input: Record<string, unknown>): unknown => expandTemplateValue(value, input, 0)

const applyParsedOutput = (outcome: PluginHookOutcome, parsed: Pick<PluginHookOutcome, 'additionalContext' | 'deniedReason' | 'continueReason' | 'updatedInput'>): boolean => {
  let total = outcome.additionalContext.reduce((sum, text) => sum + text.length, 0)
  for (const text of parsed.additionalContext) {
    if (total >= maxTotalContextChars) break
    const bounded = text.slice(0, Math.max(0, maxTotalContextChars - total))
    if (!bounded) break
    outcome.additionalContext.push(bounded)
    total += bounded.length
  }
  if (parsed.deniedReason !== undefined) outcome.deniedReason ??= parsed.deniedReason
  if (parsed.continueReason !== undefined) outcome.continueReason ??= parsed.continueReason
  if (parsed.updatedInput !== undefined) outcome.updatedInput = parsed.updatedInput
  return parsed.deniedReason !== undefined || parsed.continueReason !== undefined
}

const runMcpHook = async (
  target: PluginHookTarget,
  handler: PluginHookHandler,
  input: Record<string, unknown>,
  timeoutMs: number,
  signal: AbortSignal,
  report: (message: string) => void,
): Promise<{ stdout: string } | undefined> => {
  if (!target.callMcpTool) {
    report('MCP 服务尚未就绪，mcp_tool hook 已跳过。')
    return undefined
  }
  const argsRaw = handler.input === undefined ? {} : expandHookTemplate(handler.input, input)
  if (!argsRaw || typeof argsRaw !== 'object' || Array.isArray(argsRaw)) throw new Error('mcp_tool hook 参数模板必须展开为对象')
  if (Buffer.byteLength(canonicalJson(argsRaw)) > maxTemplateBytes) throw new Error('mcp_tool hook 参数模板展开后超过上限')
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(new Error('timeout')), timeoutMs)
  const combined = AbortSignal.any([signal, abort.signal])
  try {
    const result = await target.callMcpTool(handler.server!, handler.tool!, argsRaw as Record<string, unknown>, combined)
    if (signal.aborted) throw abortError(signal)
    if (result.isError) {
      report('mcp_tool hook 返回错误结果，按 fail-open 跳过。')
      return undefined
    }
    const text = result.texts.join('\n').slice(0, maxHookOutputBytes)
    return { stdout: text }
  } catch (error: unknown) {
    if (signal.aborted) throw error instanceof Error ? abortError(signal) : abortError(signal)
    report(`mcp_tool hook 失败，按 fail-open 跳过：${error instanceof Error ? error.message.slice(0, 200) : '未知错误'}`)
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

/** Execute matching trusted hooks for one lifecycle event in deterministic record/entry order. */
export const runPluginHooks = async (options: RunPluginHooksOptions): Promise<PluginHookOutcome> => {
  const outcome: PluginHookOutcome = { additionalContext: [], diagnostics: [], diagnosticEntries: [], executed: 0 }
  const baseInput: Record<string, unknown> = { ...options.input, hook_event_name: options.event }
  for (const target of options.targets) {
    const report = (message: string): void => {
      const bounded = message.slice(0, 500)
      outcome.diagnostics.push(bounded)
      outcome.diagnosticEntries.push({ pluginId: target.pluginId, event: options.event, at: Date.now(), message: bounded })
    }
    const reportBackground = (message: string): void => {
      options.onBackgroundDiagnostic?.({ pluginId: target.pluginId, event: options.event, at: Date.now(), message: message.slice(0, 500) })
    }
    for (const handler of target.entries) {
      options.signal.throwIfAborted()
      if (handler.event !== options.event || !matcherMatches(handler.matcher, baseInput as PluginHookHookInput)) continue
      const timeoutLimit = options.event === 'SessionEnd' || options.event === 'Interrupt' ? 3000 : 600000
      const defaultTimeout = options.event === 'SessionEnd' || options.event === 'Interrupt' ? 1000 : 600000
      const timeoutMs = Math.min(handler.timeoutSeconds !== undefined ? handler.timeoutSeconds * 1000 : defaultTimeout, timeoutLimit)
      if (handler.async) {
        if (options.event === 'SessionEnd') {
          report('SessionEnd hook 不支持 async；已跳过。')
          continue
        }
        if (handler.type === 'command') {
          const command = hookCommandFor(handler)
          const controller = new AbortController()
          const release = options.scope.trackBackground(target.pluginId, controller)
          if (!release) {
            report('后台 hook 并发超过上限；已跳过。')
            continue
          }
          void runCommand({
            command: command.command,
            args: command.args,
            root: target.root,
            dataDirectory: target.dataDirectory,
            payload: canonicalJson(baseInput),
            timeoutMs,
            signal: controller.signal,
            scope: options.scope,
          })
            .then(
              (result) => {
                if (!result.ok && !controller.signal.aborted) reportBackground(result.reason)
              },
              (error: unknown) => {
                if (!controller.signal.aborted) reportBackground(`后台 hook 执行失败：${error instanceof Error ? error.message : '未知错误'}`)
              },
            )
            .finally(release)
        } else {
          const controller = new AbortController()
          const release = options.scope.trackBackground(target.pluginId, controller)
          if (!release) {
            report('后台 hook 并发超过上限；已跳过。')
            continue
          }
          const backgroundDiagnostics: string[] = []
          void runMcpHook(target, handler, baseInput, timeoutMs, controller.signal, (message) => backgroundDiagnostics.push(message))
            .then(() => {
              if (controller.signal.aborted) return
              for (const message of backgroundDiagnostics) reportBackground(message)
            })
            .catch((error: unknown) => {
              if (!controller.signal.aborted) reportBackground(`后台 hook 执行失败：${error instanceof Error ? error.message : '未知错误'}`)
            })
            .finally(release)
        }
        outcome.executed++
        continue
      }
      const controller = new AbortController()
      const release = options.scope.trackForeground(target.pluginId, controller)
      const runSignal = AbortSignal.any([options.signal, controller.signal])
      let stdout: string | undefined
      try {
        runSignal.throwIfAborted()
        if (handler.type === 'command') {
          const command = hookCommandFor(handler)
          const commandResult = await runCommand({
            command: command.command,
            args: command.args,
            root: target.root,
            dataDirectory: target.dataDirectory,
            payload: canonicalJson(baseInput),
            timeoutMs,
            signal: runSignal,
            scope: options.scope,
          })
          if (!commandResult.ok) {
            if (runSignal.aborted) throw abortError(runSignal)
            report(commandResult.reason)
          } else stdout = commandResult.stdout
        } else {
          stdout = (await runMcpHook(target, handler, baseInput, timeoutMs, runSignal, report))?.stdout
        }
        runSignal.throwIfAborted()
      } catch (error: unknown) {
        if (runSignal.aborted) throw error instanceof Error ? error : abortError(runSignal)
        report(`hook ${target.pluginId}/${handler.event} 配置或执行失败：${error instanceof Error ? error.message : '未知错误'}`)
        continue
      } finally {
        release()
      }
      outcome.executed++
      if (stdout === undefined) continue
      const parsed = parseHookOutput(options.event, stdout, report)
      if (applyParsedOutput(outcome, parsed)) break
    }
    if (outcome.deniedReason !== undefined || outcome.continueReason !== undefined) break
  }
  return outcome
}

/** Validate hook updatedInput against the target tool's own schema; unknown changes fail closed. */
export const hookToolInput = (toolName: string, args: unknown): unknown => toolInputForHook(toolName, args)

export const applyHookUpdatedInput = (toolName: string, parameters: TSchema, currentArgs: unknown, updatedInput: unknown): unknown => {
  if (!updatedInput || typeof updatedInput !== 'object' || Array.isArray(updatedInput)) throw new Error('hook updatedInput 必须是对象')
  const update = updatedInput as Record<string, unknown>
  if ((toolName === 'bash' || toolName === 'pwsh') && !Array.isArray(currentArgs) && currentArgs && typeof currentArgs === 'object') {
    const current = currentArgs as Record<string, unknown>
    if (Object.keys(update).some((key) => key !== 'command' && !Object.hasOwn(current, key))) throw new Error('hook updatedInput 包含未知字段')
    return parseDto(parameters, snapshotJsonValue({ ...current, ...update }))
  }
  return parseDto(parameters, snapshotJsonValue(update))
}
