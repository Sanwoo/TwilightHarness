/**
 * Filesystem skill frontmatter parsing and bounded resource reads.
 * Selected roots authorize text reads only; metadata never changes execution authority.
 */
import type { SkillSummary } from '@workspace/shared/capabilities'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { parse as parseYaml } from 'yaml'
import { decodeWorkspaceText } from '../../resources/workspace/workspace-fs.ts'
import { containsPath } from '../../storage/path-containment.ts'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'

/** True when a filesystem error means the selected skill path is simply absent. */
export const isAbsentSkillError = (error: unknown): boolean => error instanceof Error && 'code' in error && ['ENOENT', 'ENOTDIR'].includes(String(error.code))

/** Normalize an unknown failure to a bounded diagnostic message. */
export const skillErrorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 1000)

const booleanField = (data: Record<string, unknown>, key: string): boolean | undefined => {
  if (!Object.hasOwn(data, key)) return undefined
  const value = data[key]
  if (typeof value === 'boolean') return value
  if (value === 1 || value === '1') return true
  if (value === 0 || value === '0') return false
  if (typeof value === 'string') {
    if (['true', 'yes', 'on'].includes(value.toLowerCase())) return true
    if (['false', 'no', 'off'].includes(value.toLowerCase())) return false
  }
  throw new Error(`${key} 必须是布尔值`)
}

const validSkillName = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(value)
const nonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const skillVersion = (metadata: unknown): string => (metadata && typeof metadata === 'object' && 'version' in metadata && typeof metadata.version === 'string' ? metadata.version : 'local')

const readFrontmatter = (raw: string): { fields: Record<string, unknown>; body: string } => {
  const match = raw.match(/^---\r?\n([\s\S]*?)^---\r?$(?:\n|$)/m)
  if (!match || match.index !== 0) throw new Error('需要 YAML frontmatter')
  const data: unknown = parseYaml(match[1]!)
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('frontmatter 必须是对象')
  return { fields: data as Record<string, unknown>, body: raw.slice(match[0].length).trim() }
}

const assertSupportedSkillFields = (fields: Record<string, unknown>): void => {
  for (const key of ['disableModelInvocation', 'modelInvocable', 'userInvocable']) if (Object.hasOwn(fields, key)) throw new Error(`不支持调用字段 ${key}`)
}

const parseSkillMetadata = (fields: Record<string, unknown>, name: string, description: string): Omit<SkillSummary, 'hash' | 'source'> => ({
  name,
  description,
  version: skillVersion(fields.metadata),
  available: true,
  reason: '',
  invocation: { modelInvocable: booleanField(fields, 'disable-model-invocation') !== true, userInvocable: booleanField(fields, 'user-invocable') !== false },
  ...(typeof fields.whenToUse === 'string' && fields.whenToUse ? { whenToUse: fields.whenToUse } : {}),
})

/** Parse the pinned DSH frontmatter grammar. Metadata never changes execution authority. */
export const parseSkill = (raw: string): { metadata: Omit<SkillSummary, 'hash' | 'source'>; body: string } => {
  const { fields, body } = readFrontmatter(raw)
  assertSupportedSkillFields(fields)
  if (!validSkillName(fields.name)) throw new Error('name 必须以小写字母开头，仅包含小写字母、数字、下划线或连字符，最多 64 字符')
  if (!nonEmptyString(fields.description)) throw new Error('需要 description')
  const metadata = parseSkillMetadata(fields, fields.name, fields.description)
  return { metadata, body }
}

/** A selected root grants text reads inside its real path, never script execution or other tool authority. */
export const readSkillText = async (root: string, path: string, base: string, signal?: AbortSignal): Promise<{ path: string; text: string }> => {
  signal?.throwIfAborted()
  if ((await realpath(root)) !== root) throw new Error('Skill 根真实路径已变化，请重新选择')
  const target = await realpath(path)
  if (!containsPath(root, target) || !containsPath(base, target)) throw new Error('Skill 引用超出已授权读取范围')
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.size > 65536) throw new ToolExecutionError('SKILL_INVALID_RESOURCE', 'Skill 资源必须是 64 KiB 以内的普通文本文件')
    signal?.throwIfAborted()
    const buffer = Buffer.alloc(65537)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const bytes = buffer.subarray(0, bytesRead)
    const after = await handle.stat()
    signal?.throwIfAborted()
    if (
      bytes.length > 65536 ||
      bytes.length !== before.size ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      before.ctimeMs !== after.ctimeMs ||
      (await realpath(path)) !== target ||
      (await realpath(root)) !== root
    )
      throw new Error('Skill 资源在读取期间变化，请重试')
    return { path: target, text: decodeWorkspaceText(bytes, target) }
  } finally {
    await handle.close()
  }
}
