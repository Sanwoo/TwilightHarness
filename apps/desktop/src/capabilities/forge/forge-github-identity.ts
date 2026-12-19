/**
 * GitHub Forge reference parsing and host authority checks.
 * Enterprise authority is the host user's existing gh host configuration, never a URL supplied by Renderer.
 */
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'
import { type ForgeRepository, type ForgeReference, ForgeRepositorySchema, ForgeReferenceSchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { ForgeError } from './forge-cli.ts'

// Reject traversal, separators and control characters before constructing any remote content endpoint.
/** Validate a repository-relative path before it reaches a remote content endpoint. */
export const forgePath = (path: string): boolean =>
  path.length > 0 &&
  path.length <= 4096 &&
  ![...path].some((character) => character === '\\' || character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) &&
  !path.split('/').some((part) => !part || part === '.' || part === '..')

/** Parse a Git remote URL or scp-style address into a repository identity. */
export const forgeRemote = (value: string): ForgeRepository | null => {
  const scp = /^(?:[^@/:]+@)?([a-z0-9.-]+):([^/]+)\/(.+)$/i.exec(value)
  try {
    const url = value.includes('://') ? new URL(value) : null
    if (url && !['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol)) return null
    const parts = (url ? url.pathname.replace(/^\//, '') : scp ? `${scp[2]}/${scp[3]}` : '')
      .replace(/\.git\/?$/, '')
      .replace(/\/$/, '')
      .split('/')
    const host = url ? (url.protocol === 'https:' || url.protocol === 'http:' ? url.host : url.hostname) : scp?.[1]
    if (!host || parts.length !== 2 || parts[1] === '.' || parts[1] === '..') return null
    return parseDto(ForgeRepositorySchema, { host: host.toLowerCase(), owner: parts[0], name: parts[1] })
  } catch {
    return null
  }
}

/** Parse a PR number or HTTPS GitHub pull URL into a bound repo reference. */
export const forgeReference = (value: string, repository: ForgeRepository | null): ForgeReference => {
  try {
    if (/^#?[1-9]\d*$/.test(value) && repository) return parseDto(ForgeReferenceSchema, { ...repository, number: Number(value.replace('#', '')) })
    const url = new URL(value)
    const match = /^\/([^/]+)\/([^/]+)\/pull\/([1-9]\d*)(?:\/.*)?$/.exec(url.pathname)
    if (!match || url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid PR URL')
    return parseDto(ForgeReferenceSchema, { host: url.host.toLowerCase(), owner: match[1], name: match[2], number: Number(match[3]) })
  } catch {
    throw new ForgeError('unsupported', '请输入完整 HTTPS PR URL，或当前 GitHub 仓库的 PR 编号。')
  }
}

/** Read configured gh hosts from the host user's config directory. */
export const configuredForgeHosts = async (): Promise<Set<string>> => {
  const directory =
    process.env.GH_CONFIG_DIR ?? (process.platform === 'win32' ? join(process.env.APPDATA ?? homedir(), 'GitHub CLI') : join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'gh'))
  const text = await readFile(join(directory, 'hosts.yml'), 'utf8').catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw new ForgeError('unavailable', '无法读取宿主 gh 主机配置。')
  })
  if (Buffer.byteLength(text) > 1048576) throw new ForgeError('too-large', 'gh 主机配置过大。')
  const value: unknown = parse(text, { maxAliasCount: 0 })
  return new Set(['github.com', ...Object.keys(value && typeof value === 'object' && !Array.isArray(value) ? value : {}).map((host) => host.toLowerCase())])
}

/** Reject any host not configured in the host user's gh configuration before access. */
export const checkHost = async (host: string): Promise<void> => {
  if (!(await configuredForgeHosts()).has(host)) throw new ForgeError('host-unconfigured', '企业主机未在宿主 gh 中配置，未发起访问。')
}
