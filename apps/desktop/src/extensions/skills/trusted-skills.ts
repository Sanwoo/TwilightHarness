import { capabilityPinKey, type CapabilityPin, type SkillSummary } from '@workspace/shared/capabilities'
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, type Stats } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unpackedPath } from '../../storage/asar-path.ts'

import { trustedSkillManifest } from './trusted-skill-manifest.ts'

export type CapabilityRole = 'main' | 'agent' | 'browser'
export interface TrustedSkill extends SkillSummary {
  roles: readonly CapabilityRole[]
  enabled: boolean
  files: Readonly<Record<string, string>>
}
export interface TrustedSkills {
  register: (name: string, input?: PluginSkill) => () => void
  isPluginSkill: (name: string) => boolean
  pin: (name: string) => CapabilityPin
  setWithdrawn: (pins: readonly CapabilityPin[]) => void
  isWithdrawn: (pin: CapabilityPin) => boolean
  summaries: (role: CapabilityRole) => SkillSummary[]
  read: (role: CapabilityRole, name: string, file?: string) => { summary: SkillSummary; file: string; text: string; references: string[] }
}

// ASAR stat identities are synthetic. Ship these pinned text resources unpacked for real inode checks.
const trustedRoot = unpackedPath(fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? '../../../bundled/trusted-skills/' : '../../trusted-skills/', import.meta.url)))
export interface PluginSkill {
  description: string
  version: string
  text: string
  roles: readonly CapabilityRole[]
  /** Optional bounded text files shipped with the skill; SKILL.md is represented by `text`. */
  files?: Readonly<Record<string, string>>
  /** Read-only installed package root exposed to the model for running skill scripts. */
  root?: string
}

/** Hash exact resource bytes; neither user content nor remote configuration contributes trust. */
export const capabilityHash = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex')

interface SkillPathIdentity {
  path: string
  stat: Stats
}
/** Validate the allowlisted skill path and capture every physical component identity. */
const resolveSkillResourcePath = (root: string, name: string, file: string): { path: string; identities: SkillPathIdentity[] } => {
  if (!/^[a-z]+(?:-[a-z]+)*$/.test(name) || !/^(SKILL\.md|references\/[a-z-]+\.md)$/.test(file)) throw new Error('Skill path is not allowlisted')
  const base = realpathSync.native(root)
  if (lstatSync(root).isSymbolicLink()) throw new Error('Linked skill directory')
  const path = join(root, name, file)
  const identities = [{ path: root, stat: lstatSync(root) }]
  let component = root
  for (const part of [name, ...file.split('/')]) {
    component = join(component, part)
    const stat = lstatSync(component)
    if (stat.isSymbolicLink()) throw new Error('Linked skill resource')
    identities.push({ path: component, stat })
  }
  if (relative(base, realpathSync.native(path)).startsWith(`..${sep}`)) throw new Error('Skill resource outside trusted root')
  return { path, identities }
}

/** Read one bounded ordinary application resource, rejecting links and path replacement. */
const readResource = (root: string, name: string, file: string): string => {
  const { path, identities } = resolveSkillResourcePath(root, name, file)
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = fstatSync(fd)
    const expected = identities.at(-1)!.stat
    if (!before.isFile() || before.size > 16384 || before.ino !== expected.ino || before.dev !== expected.dev) throw new Error('Skill resource changed or exceeds limit')
    /** Recheck every path component around the read, including the trusted root identity. */
    const recheck = (): void => {
      for (const entry of identities) {
        const stat = lstatSync(entry.path)
        if (stat.isSymbolicLink() || stat.dev !== entry.stat.dev || stat.ino !== entry.stat.ino) throw new Error('Skill path changed during read')
      }
    }
    recheck()
    const bytes = Buffer.alloc(16385)
    const length = readSync(fd, bytes, 0, bytes.length, 0)
    const after = lstatSync(path)
    recheck()
    if (length > 16384 || length !== before.size || after.ino !== before.ino || after.dev !== before.dev || after.mtimeMs !== before.mtimeMs || after.isSymbolicLink())
      throw new Error('Skill resource changed during read')
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length))
  } finally {
    closeSync(fd)
  }
}

/** Verify all pinned files before exposing metadata or body; unknown files are never enumerated. */
const verifyTrustedSkill = (root: string, skill: TrustedSkill): { summary: SkillSummary; files: Record<string, string> } => {
  if (capabilityHash(JSON.stringify(skill.files)) !== skill.hash) throw new Error('Skill manifest hash mismatch')
  const files: Record<string, string> = {}
  for (const [file, hash] of Object.entries(skill.files)) {
    const text = readResource(root, skill.name, file)
    if (capabilityHash(text) !== hash) throw new Error(`Skill resource hash mismatch: ${skill.name}`)
    files[file] = text
  }
  const header = files['SKILL.md']?.match(/^---\nname: ([a-z-]+)\ndescription: ([^\n]+)\nmetadata:\n {2}version: "([\d.]+)"\n---\n\n([\s\S]+)$/)
  if (!header || header[1] !== skill.name || header[2] !== skill.description || header[3] !== skill.version) throw new Error('Skill metadata mismatch')
  return { summary: { name: skill.name, description: skill.description, version: skill.version, hash: skill.hash, available: skill.available, reason: skill.reason }, files }
}

/** Own the mutable skill registrations and their pin/withdrawal lifecycle. */
const createSkillRegistryState = () => {
  const registeredSkills = new Set<string>()
  const installedSummaries = new Map<string, SkillSummary>()
  const pluginSkills = new Map<string, PluginSkill>()
  const withdrawnPluginSkills = new Set<string>()
  const setWithdrawn = (pins: readonly CapabilityPin[]): void => {
    withdrawnPluginSkills.clear()
    pins.forEach((pin) => withdrawnPluginSkills.add(capabilityPinKey(pin)))
  }
  const isWithdrawn = (pin: CapabilityPin): boolean => !registeredSkills.has(pin.name) && withdrawnPluginSkills.has(capabilityPinKey(pin))
  const pin = (name: string): CapabilityPin => {
    const skill = pluginSkills.get(name)
    if (!skill) throw new Error('Unregistered plugin skill')
    return { name, version: skill.version, hash: capabilityHash(JSON.stringify(skill)) }
  }
  const register = (name: string, input?: PluginSkill): (() => void) => {
    if (registeredSkills.has(name) || (!input && !trustedSkillManifest.some((skill) => skill.name === name))) throw new Error('Unregistered or duplicate trusted skill')
    if (input) {
      const files = input.files ?? {}
      const fileEntries = Object.entries(files)
      if (
        trustedSkillManifest.some((skill) => skill.name === name) ||
        !/^[a-z][a-z0-9_-]{0,63}$/.test(name) ||
        !input.text ||
        Buffer.byteLength(input.text, 'utf8') > 65536 ||
        !input.description ||
        input.description.length > 1000 ||
        !input.version ||
        input.version.length > 40 ||
        !input.roles.every((role) => ['main', 'agent', 'browser'].includes(role)) ||
        fileEntries.length > 64 ||
        fileEntries.some(
          ([file, text]) =>
            !/^(?:references|scripts|assets)\/(?:(?!\.\.?\/|\.\.?$)[A-Za-z0-9._-]+\/)*(?!\.\.?\/|\.\.?$)[A-Za-z0-9._-]+$/.test(file) ||
            typeof text !== 'string' ||
            !text ||
            Buffer.byteLength(text, 'utf8') > 65536,
        ) ||
        fileEntries.reduce((sum, [, text]) => sum + (typeof text === 'string' ? Buffer.byteLength(text, 'utf8') : 0), 0) > 262144
      )
        throw new Error('Invalid plugin skill')
      pluginSkills.set(name, structuredClone({ ...input, files }))
    }
    registeredSkills.add(name)
    return (): void => {
      registeredSkills.delete(name)
      pluginSkills.delete(name)
    }
  }
  return { registeredSkills, installedSummaries, pluginSkills, setWithdrawn, isWithdrawn, pin, register }
}

/** Build a registry exclusively from a code-owned manifest; injection is for local tests, never IPC. */
export const createTrustedSkills = (root = trustedRoot, manifest: readonly TrustedSkill[] = trustedSkillManifest): TrustedSkills => {
  const state = createSkillRegistryState()
  if (new Set(manifest.map((skill): string => skill.name)).size !== manifest.length) throw new Error('Duplicate trusted skill name')
  return {
    register: state.register,
    isPluginSkill: (name) => manifest === trustedSkillManifest && state.pluginSkills.has(name),
    pin: state.pin,
    setWithdrawn: state.setWithdrawn,
    isWithdrawn: state.isWithdrawn,
    /** Return role-filtered metadata only; disabled skills are absent from the catalog. */
    summaries: (role): SkillSummary[] =>
      manifest
        .filter((skill): boolean => skill.enabled && (manifest !== trustedSkillManifest || state.registeredSkills.has(skill.name)) && skill.roles.includes(role))
        .map((skill): SkillSummary => {
          if (root !== trustedRoot || manifest !== trustedSkillManifest) return verifyTrustedSkill(root, skill).summary
          const key = `${root}:${skill.name}:${skill.version}:${skill.hash}`
          const cached = state.installedSummaries.get(key)
          if (cached) return structuredClone(cached)
          const summary = verifyTrustedSkill(root, skill).summary
          state.installedSummaries.set(key, summary)
          return structuredClone(summary)
        })
        .concat(
          manifest === trustedSkillManifest
            ? [...state.pluginSkills].filter(([, skill]) => skill.roles.includes(role)).map(([name, skill]) => ({ ...state.pin(name), description: skill.description, available: true, reason: '' }))
            : [],
        ),
    /** Load only a named trusted body or its explicitly pinned references, without executing anything. */
    read: (role, name, file = 'SKILL.md'): ReturnType<TrustedSkills['read']> => {
      const plugin = manifest === trustedSkillManifest ? state.pluginSkills.get(name) : undefined
      if (plugin) {
        if (!plugin.roles.includes(role)) throw new Error('Plugin skill is unavailable for this role or file')
        if (file === 'SKILL.md')
          return {
            summary: { ...state.pin(name), description: plugin.description, available: true, reason: '' },
            file,
            text: plugin.root ? `${plugin.text}\n\nPlugin root (read-only; scripts can be run with authorized tools): ${plugin.root}\n` : plugin.text,
            references: Object.keys(plugin.files ?? {}),
          }
        const text = Object.hasOwn(plugin.files ?? {}, file) ? plugin.files![file] : undefined
        if (text === undefined) throw new Error('Plugin skill is unavailable for this role or file')
        return {
          summary: { ...state.pin(name), description: plugin.description, available: true, reason: '' },
          file,
          text,
          references: Object.keys(plugin.files ?? {}).filter((path) => path !== file),
        }
      }
      const skill = manifest.find(
        (entry): boolean => entry.name === name && entry.enabled && (manifest !== trustedSkillManifest || state.registeredSkills.has(entry.name)) && entry.roles.includes(role),
      )
      if (!skill || !Object.hasOwn(skill.files, file)) throw new Error('Skill or reference is not allowed for this role')
      const { summary, files } = verifyTrustedSkill(root, skill)
      if (!summary.available) throw new Error(summary.reason)
      return { summary, file, text: files[file]!, references: Object.keys(files).filter((path): boolean => path !== 'SKILL.md') }
    },
  }
}
