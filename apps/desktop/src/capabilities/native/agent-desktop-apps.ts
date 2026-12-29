/**
 * Module: capabilities/native/agent-desktop-apps
 * Responsibility: running/installed application discovery and stable application identity construction.
 * Boundary: CLI and macOS file metadata reads; no persistence or IPC policy.
 */
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { NativeApps, NativeIdentity } from '@workspace/shared/capabilities'
import { runAgentDesktop } from './agent-desktop-cli.ts'

const execute = promisify(execFile)

export interface RunningApp {
  pid: number
  name: string
  bundleId?: string
  presentation?: string
}

export interface InstalledApp {
  path: string
  executablePath: string
  name: string
  bundleId?: string
}

const digest = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex')
const resolvePath = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

const executablePath = async (pid: number): Promise<string | undefined> => {
  try {
    const { stdout } = await execute('/bin/ps', ['-p', String(pid), '-o', 'comm='], { timeout: 3000 })
    const value = stdout.trim()
    return value.length > 0 ? resolvePath(value) : undefined
  } catch {
    return undefined
  }
}

/** Build the stable application identity shared by running and installed applications. */
export const appIdentity = (name: string, bundleId: string | undefined, path: string | undefined): NativeIdentity => {
  const bundle = bundleId?.trim()
  if (bundle) return { id: digest(`macos:bundle-id:${bundle}`), name, ...(path ? { executablePath: path } : {}), persistable: true }
  if (!path) throw new Error('Application selection requires a bundle identifier or an executable path')
  const resolved = resolvePath(path)
  return { id: digest(`macos:executable-path:${resolved}`), name, executablePath: resolved, persistable: true }
}

const asRecord = (value: unknown): Record<string, unknown> => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {})

/** List regular running applications reported by agent-desktop. */
export const listRunningApps = async (binary: string, session: string): Promise<RunningApp[]> => {
  const data = asRecord(await runAgentDesktop(binary, session, ['list-apps']))
  const apps = Array.isArray(data['apps']) ? data['apps'] : []
  return apps.flatMap((raw): RunningApp[] => {
    const app = asRecord(raw)
    const pid = Number(app['pid'])
    const name = typeof app['name'] === 'string' ? app['name'] : ''
    if (!Number.isInteger(pid) || pid <= 0 || !name) return []
    if (app['presentation'] === 'background') return []
    return [
      {
        pid,
        name,
        ...(typeof app['bundle_id'] === 'string' && app['bundle_id'] ? { bundleId: app['bundle_id'] } : {}),
        ...(typeof app['presentation'] === 'string' ? { presentation: app['presentation'] } : {}),
      },
    ]
  })
}

const installedCache = new Map<string, InstalledApp | null>()

const readInstalledApp = async (path: string): Promise<InstalledApp | null> => {
  const cached = installedCache.get(path)
  if (cached !== undefined) return cached
  try {
    const { stdout } = await execute('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(path, 'Contents/Info.plist')], { timeout: 3000, maxBuffer: 1024 * 1024 })
    const info = asRecord(JSON.parse(stdout))
    const executable = typeof info['CFBundleExecutable'] === 'string' ? info['CFBundleExecutable'] : ''
    if (!executable) throw new Error('missing executable')
    const name =
      (typeof info['CFBundleDisplayName'] === 'string' && info['CFBundleDisplayName']) ||
      (typeof info['CFBundleName'] === 'string' && info['CFBundleName']) ||
      path
        .split('/')
        .at(-1)!
        .replace(/\.app$/iu, '')
    const value: InstalledApp = {
      path: resolvePath(path),
      executablePath: resolvePath(join(path, 'Contents/MacOS', executable)),
      name,
      ...(typeof info['CFBundleIdentifier'] === 'string' && info['CFBundleIdentifier'] ? { bundleId: info['CFBundleIdentifier'] } : {}),
    }
    installedCache.set(path, value)
    return value
  } catch {
    installedCache.set(path, null)
    return null
  }
}

const scanDirectory = async (directory: string, depth: number, found: Map<string, InstalledApp>): Promise<void> => {
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const path = join(directory, entry.name)
    if (entry.name.toLowerCase().endsWith('.app')) {
      const app = await readInstalledApp(path)
      if (app) found.set(app.path, app)
    } else if (entry.isDirectory() && depth > 0) {
      await scanDirectory(path, depth - 1, found)
    }
  }
}

const installedApps = async (): Promise<InstalledApp[]> => {
  const found = new Map<string, InstalledApp>()
  await Promise.all([join('/Applications'), join('/System/Applications'), join(homedir(), 'Applications'), '/System/Library/CoreServices'].map((dir) => scanDirectory(dir, 2, found)))
  return [...found.values()]
}

const matchesInstalled = (app: InstalledApp, normalized: string, exact: boolean): boolean => {
  if (!normalized) return false
  const values = [
    app.name,
    app.path,
    app.path
      .split('/')
      .at(-1)
      ?.replace(/\.app$/iu, '') ?? '',
    app.bundleId ?? '',
  ].map((value) => value.toLowerCase())
  return exact ? values.some((value) => value === normalized) : values.some((value) => value.includes(normalized))
}

/** Search installed and running applications with a bounded result list. */
export const findApps = async (binary: string, session: string, query: string, limit: number): Promise<NativeApps> => {
  const running = await listRunningApps(binary, session)
  const installed = await installedApps()
  const results = new Map<string, NativeApps[number]>()
  const normalized = query.trim().toLowerCase()
  for (const app of running) {
    const id = app.bundleId ?? `pid:${app.pid}`
    if (![app.name, app.bundleId ?? '', String(app.pid)].some((value) => value.toLowerCase().includes(normalized))) continue
    results.set(id, { id, displayName: app.name, pid: app.pid, isRunning: true })
  }
  for (const app of installed) {
    if (!matchesInstalled(app, normalized, false)) continue
    const id = app.bundleId ?? app.path
    const existing = results.get(id)
    results.set(id, { id, displayName: app.name, path: app.path, isRunning: existing?.isRunning ?? false, ...(existing?.pid === undefined ? {} : { pid: existing.pid }) })
    if (results.size > limit) throw Object.assign(new Error('Too many matching applications; use a more specific name or path'), { code: 'AMBIGUOUS_APP' })
  }
  return [...results.values()].slice(0, 1000)
}

/** Resolve one running or installed application for selection. */
export const resolveAppSelection = async (
  binary: string,
  session: string,
  selector: string,
): Promise<{ kind: 'running'; app: RunningApp; identity: NativeIdentity } | { kind: 'pending'; app: InstalledApp; identity: NativeIdentity }> => {
  const running = await listRunningApps(binary, session)
  const selectorLower = selector.toLowerCase()
  const matched = running.filter((app) => app.name.toLowerCase() === selectorLower || app.bundleId === selector || String(app.pid) === selector)
  if (matched.length > 1) {
    const error = new Error('Select an exact PID from listApps') as Error & { code?: string }
    error.code = 'AMBIGUOUS_APP'
    throw error
  }
  if (matched.length === 1) {
    const app = matched[0]!
    const path = await executablePath(app.pid)
    return { kind: 'running', app, identity: appIdentity(app.name, app.bundleId, path) }
  }
  if (selector.startsWith('/')) {
    const installed = await readInstalledApp(selector)
    if (installed) {
      const runningApp = running.find((app) => app.pid > 0 && (app.name === installed.name || app.bundleId === installed.bundleId))
      const identity = appIdentity(installed.name, installed.bundleId, installed.executablePath)
      return runningApp ? { kind: 'running', app: runningApp, identity } : { kind: 'pending', app: installed, identity }
    }
  }
  const installedMatches = (await installedApps()).filter((app) => matchesInstalled(app, selector.trim().toLowerCase(), true))
  if (installedMatches.length > 1) {
    const error = new Error('Too many matching applications; use a more specific name or path') as Error & { code?: string }
    error.code = 'AMBIGUOUS_APP'
    throw error
  }
  const installed = installedMatches[0]
  if (installed) return { kind: 'pending', app: installed, identity: appIdentity(installed.name, installed.bundleId, installed.executablePath) }
  const error = new Error('No running or installed application matches selector') as Error & { code?: string }
  error.code = 'APP_UNAVAILABLE'
  throw error
}
