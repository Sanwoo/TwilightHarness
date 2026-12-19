/**
 * Plugin manager text redaction, dependency manifest parsing and workspace build settings.
 * Build decisions are invocation-local; saved allowBuilds entries are never durable authorization.
 */
import { existsSync, readFileSync } from 'node:fs'
import { parseDocument } from 'yaml'
import { savePluginFile } from './plugin-installation.ts'

/** Plugin identities that ship with the application and cannot be managed or replaced. */
export const protectedPluginIds: string[] = ['general', 'plugin-manager']

/** Read an optional text file, returning null when it does not exist. */
export const optionalPluginFile = (path: string): string | null => (existsSync(path) ? readFileSync(path, 'utf8') : null)

/** Read installed plugin package names from the profile plugin manifest. */
export const readPluginDependencies = (path: string): Map<string, string> => {
  const manifest: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (!manifest || typeof manifest !== 'object') throw new Error('Invalid plugin installation manifest')
  if (!('dependencies' in manifest)) return new Map()
  if (!manifest.dependencies || typeof manifest.dependencies !== 'object' || Array.isArray(manifest.dependencies)) throw new Error('Invalid plugin dependencies')
  return new Map(Object.entries(manifest.dependencies).filter((row): row is [string, string] => typeof row[1] === 'string'))
}

/** Redact credentials from operation diagnostics before receipts or errors persist them. */
export const redactPluginText = (text: string): string => {
  let safe = text.replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[redacted]@').replace(/((?:token|password|secret|api[_-]?key|authorization)\s*[=:]\s*)[^\s,;]+/gi, '$1[redacted]')
  Object.entries(process.env)
    .filter(([key, value]) => /key|token|secret|password|credential|authorization/i.test(key) && value && value.length >= 4)
    .forEach(([, value]) => {
      safe = safe.replaceAll(value!, '[redacted]')
    })
  return safe.slice(-131072)
}

/** Write invocation-local allowBuilds entries into the pnpm workspace settings file. */
export const savePluginBuilds = async (workspacePath: string, builds: string[]): Promise<void> => {
  const original = optionalPluginFile(workspacePath)
  const document = parseDocument(original ?? '{}')
  const settings = document.toJS()
  if (document.errors.length || !settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('Malformed plugin workspace settings')
  document.set('allowBuilds', Object.fromEntries(builds.map((name) => [name, true])))
  const next = document.toString()
  if (next !== original) await savePluginFile(workspacePath, next)
}
