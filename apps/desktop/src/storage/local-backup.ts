import type { BlobRef, ImageAttachmentRef } from '@workspace/shared'
import { ChatFileSchema, parseChatDocument } from '@workspace/shared/sessions'
import { ExecutionSettingsStateSchema, TaskStateSchema } from '@workspace/shared/tasks'
import { ImageAttachmentRefSchema } from '@workspace/shared/capabilities'
import { ScheduleStateSchema } from '@workspace/shared/schedules'
import { Sha256Schema, BlobRefSchema, Revision, parseDto } from '@workspace/shared/common'
import { type LocalIdentity } from '../app/profile.ts'
import { validateSchedules } from '../automation/schedules/schedule-storage.ts'
import { ActorCheckpointSchema, PersistedTaskSchema } from '../sessions/session-task-store.ts'

import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { Type, type Static, type TSchema } from 'typebox'
import { ConversationStateSchema, SavedChatDraftSchema, SavedChatInputSchema } from '../sessions/conversation-schema.ts'
import { ForkRecordSchema, ForkSeedSchema } from '../sessions/history-pin.ts'
import { openSessionJournal } from '../sessions/session-journal.ts'

import { Value } from 'typebox/value'
import { createImageAttachments } from '../resources/attachments/image-attachments.ts'
import { parseEnvelopeState } from './envelope.ts'
import { checkedPath, readBlob, readBounded } from './local-files.ts'
import { PreferencesStateSchema, ProjectsStateSchema } from './profile-storage-schema.ts'
import { BACKUP_FORMAT } from './storage-format.ts'

const exact = { additionalProperties: false }
const ManifestSchema = Type.Object(
  {
    format: Type.Literal(BACKUP_FORMAT),
    appVersion: Type.String({ maxLength: 64 }),
    createdAt: Revision,
    identity: Type.Object({ profileId: Type.String(), deviceId: Type.String() }, exact),
    files: Type.Array(Type.Object({ path: Type.String({ maxLength: 1024 }), bytes: Revision, sha256: Sha256Schema }, exact), { maxItems: 50000 }),
  },
  exact,
)
type Manifest = Static<typeof ManifestSchema>
type FileDigest = { bytes: number; sha256: string }
type BackupFiles = Map<string, FileDigest>

/** Validate one exact current persist envelope without migrating or modifying its source. */
const state = (bytes: Buffer, schema: TSchema, version: number): unknown => parseEnvelopeState(JSON.parse(bytes.toString('utf8')), version, schema)

/** Collect schema-validated blob references only; arbitrary object strings never become copy paths. */
const references = (value: unknown): BlobRef[] => {
  if (!value || typeof value !== 'object') return []
  if ('id' in value && 'hash' in value && 'bytes' in value && Object.keys(value).length === 3) return [parseDto(BlobRefSchema, value)]
  return Object.entries(value).flatMap(([key, entry]) => (key === 'imageSource' ? [] : references(entry)))
}

/** Read only committed stores and all their referenced files from an already quiesced profile scope. */
const collectBackup = (directory: string, visit: (path: string, bytes: Buffer) => void = (): void => {}, historyRoot?: string): BackupFiles => {
  const files: BackupFiles = new Map()
  const images = createImageAttachments(join(directory, 'attachments/v1'), join(directory, 'cache'))
  const inspected = new Set<string>()
  const imageRefs = new Map<string, ImageAttachmentRef>()
  let total = 0
  /** Keep only hashes in memory; callers consume each verified file before its bytes are released. */
  const retain = (path: string, bytes: Buffer): void => {
    const digest = { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
    const prior = files.get(path)
    if (prior) {
      if (prior.bytes !== digest.bytes || prior.sha256 !== digest.sha256) throw new Error('Conflicting backup reference')
      return
    }
    total += bytes.length
    if (total > 512 * 1024 * 1024 || files.size >= 50000) throw new Error('Backup exceeds bounded export size')
    files.set(path, digest)
    visit(path, bytes)
  }
  /** Retain exact bytes after bounded envelope validation. */
  const store = (name: string, schema: Parameters<typeof state>[1], version = 1): unknown => {
    const bytes = readBounded(directory, name, 1024 * 1024)
    const value = state(bytes, schema, version)
    retain(name, bytes)
    return value
  }
  const projects = parseDto(ProjectsStateSchema, existsSync(join(directory, 'projects.json')) ? store('projects.json', ProjectsStateSchema, 2) : { revision: 0, sequence: 0, projects: [] })
  if (existsSync(join(directory, 'schedules.json'))) {
    const bytes = readBounded(directory, 'schedules.json', 16 * 1024 * 1024)
    validateSchedules(state(bytes, ScheduleStateSchema, 1))
    retain('schedules.json', bytes)
  }
  if (existsSync(join(directory, 'execution-settings.json'))) store('execution-settings.json', ExecutionSettingsStateSchema)
  if (existsSync(join(directory, 'ui-preferences.json'))) store('ui-preferences.json', PreferencesStateSchema)
  /** Only structured image identities supply paths; text and user-provided path strings are never followed. */
  const collectImages = (project: string, value: unknown): void => {
    if (!value || typeof value !== 'object') return
    if ('kind' in value && value.kind === 'image' && 'fileId' in value) {
      const ref = parseDto(ImageAttachmentRefSchema, value)
      if (ref.projectId !== project) throw new Error('Backup image ownership mismatch')
      const prior = imageRefs.get(ref.hash)
      if (prior && (prior.bytes !== ref.bytes || prior.mediaType !== ref.mediaType || prior.width !== ref.width || prior.height !== ref.height)) throw new Error('Conflicting backup image')
      if (!prior) {
        const image = images.resolve(ref)
        retain(relative(directory, image.path).split('\\').join('/'), image.data)
        imageRefs.set(ref.hash, ref)
      }
      return
    }
    if (Value.Check(ChatFileSchema, value) && value.image) {
      collectImages(project, value.image)
      if (value.imageSource) {
        const source = images.exportSource(value.image, value.imageSource)
        retain(relative(directory, source.path).split('\\').join('/'), source.data)
      }
      return
    }
    Object.values(value).forEach((entry) => collectImages(project, entry))
  }
  const read = (project: string, ref: BlobRef): Buffer => readBlob(checkedPath(directory, `artifacts/${project}`), ref)
  const inspectText = (project: string, text: string): void => {
    // Transcript segments form one JSON array; message records may instead be JSONL.
    let decoded: unknown
    try {
      decoded = JSON.parse(text) as unknown
    } catch {
      for (const line of text.split('\n').filter(Boolean)) {
        let message: unknown
        try {
          message = JSON.parse(line) as unknown
        } catch {
          continue
        }
        collectImages(project, message)
      }
      return
    }
    collectImages(project, decoded)
  }
  const inspect = (project: string, value: unknown): void => {
    if (!value || typeof value !== 'object') return
    for (const [key, entry] of Object.entries(value)) {
      if (key === 'context' && Array.isArray(entry) && entry.every((ref) => Value.Check(BlobRefSchema, ref))) {
        const refs = entry as BlobRef[]
        const identity = `${project}/context/${refs.map((ref) => ref.hash).join(':')}`
        if (!inspected.has(identity)) {
          inspected.add(identity)
          inspectText(project, refs.map((ref) => read(project, ref).toString('utf8')).join(''))
        }
      } else if (['messages', 'result', 'response', 'payload', 'pendingInputs'].includes(key)) {
        for (const ref of references(entry)) {
          const identity = `${project}/${ref.id}`
          if (inspected.has(identity)) continue
          inspected.add(identity)
          inspectText(project, read(project, ref).toString('utf8'))
        }
      } else if ((key === 'snapshot' || key === 'seed') && Value.Check(BlobRefSchema, entry)) {
        const identity = `${project}/${entry.id}`
        if (inspected.has(identity)) continue
        inspected.add(identity)
        const snapshot = parseDto(key === 'snapshot' ? TaskStateSchema : ForkSeedSchema, JSON.parse(read(project, entry).toString('utf8')) as unknown)
        collect(project, snapshot)
      } else inspect(project, entry)
    }
  }
  /** Copy a verified immutable reference from its actual project namespace. */
  const collect = (project: string, value: unknown, structured = true): void => {
    for (const ref of references(value)) {
      const path = `artifacts/${project}/${ref.id}`
      const prior = files.get(path)
      if (prior) {
        if (prior.bytes !== ref.bytes || prior.sha256 !== ref.hash) throw new Error('Conflicting backup reference')
        continue
      }
      retain(path, read(project, ref))
    }
    if (structured) {
      collectImages(project, value)
      inspect(project, value)
    }
  }
  for (const project of projects.projects) {
    collect(project.id, project, false)
  }
  const root = historyRoot ?? join(directory, 'sessions-v2')
  const encoding = existsSync(join(root, 'storage.json'))
    ? parseDto(Type.Object({ version: Type.Literal(2), compression: Type.Enum(['none', 'zstd']) }, exact), JSON.parse(readBounded(root, 'storage.json', 1024).toString('utf8')) as unknown).compression
    : 'zstd'
  const journal = openSessionJournal(directory, undefined, { root, compression: encoding })
  journal.visit((key, value): void => {
    if (key === 'fork:seed') {
      const fork = parseDto(ForkRecordSchema, value)
      collect(fork.task.projectId, fork)
    } else if (key.startsWith('task:')) {
      const task = parseDto(PersistedTaskSchema, value)
      if (key !== `task:${task.taskId}/${task.version}` || !projects.projects.some((project): boolean => project.id === task.projectId)) throw new Error('Backup task ownership mismatch')
      collect(task.projectId, task)
    } else if (key.startsWith('actor:')) {
      const actor = parseDto(ActorCheckpointSchema, value)
      if (!projects.projects.some((project) => project.id === actor.projectId)) throw new Error('Backup actor ownership mismatch')
      collect(actor.projectId, actor)
    } else if (key.startsWith('draft:') || key.startsWith('input:')) {
      const saved = key.startsWith('input:') ? (value as { input: unknown }).input : value
      const checked = key.startsWith('input:') ? parseDto(SavedChatInputSchema, saved) : parseDto(SavedChatDraftSchema, saved)
      if (!projects.projects.some((project): boolean => project.id === checked.projectId)) throw new Error('Backup chat ownership mismatch')
      collect(checked.projectId, checked.blob, false)
      collectImages(checked.projectId, parseChatDocument(JSON.parse(read(checked.projectId, checked.blob).toString('utf8')) as unknown))
    } else if (key.startsWith('conversation:')) {
      const conversation = parseDto(ConversationStateSchema, value)
      if (!projects.projects.some((project): boolean => project.id === conversation.projectId)) throw new Error('Backup conversation ownership mismatch')
    }
  })
  if (existsSync(join(journal.root, 'storage.json'))) retain('sessions-v2/storage.json', readBounded(journal.root, 'storage.json', 1024))
  for (const path of journal.files()) {
    const name = relative(journal.root, path)
    retain(`sessions-v2/${name}`, readBounded(journal.root, name, 512 * 1024 * 1024))
  }
  return files
}

/** Write a new versioned backup after the caller has checkpointed, sealed and closed all writers. */
export const writeBackup = (directory: string, parent: string, identity: LocalIdentity, appVersion: string, expected?: Manifest, historyRoot?: string): string => {
  const destination = join(realpathSync(parent), `TwilightHarness-backup-${randomUUID()}`)
  const staging = `${destination}.partial`
  mkdirSync(staging, { mode: 0o700 })
  try {
    const files = collectBackup(
      directory,
      (path, bytes): void => {
        mkdirSync(dirname(join(staging, path)), { recursive: true, mode: 0o700 })
        writeFileSync(join(staging, path), bytes, { flag: 'wx', mode: 0o600, flush: true })
      },
      historyRoot,
    )
    if (expected) verifyFiles(expected, files)
    const manifest = {
      format: BACKUP_FORMAT,
      appVersion,
      createdAt: Date.now(),
      identity,
      files: [...files].map(([path, digest]): Manifest['files'][number] => ({ path, ...digest })),
    }
    writeFileSync(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600, flush: true })
    verifyBackup(staging, appVersion)
    renameSync(staging, destination)
    return destination
  } catch (error: unknown) {
    rmSync(staging, { recursive: true, force: true })
    throw error
  }
}

export class UnsupportedBackupError extends Error {
  constructor() {
    super('旧备份格式不兼容当前版本的数据结构，请使用兼容版本读取或生成新格式备份。')
  }
}

/** Verify exact file membership, versions, references and hashes before any isolated restore. */
export const verifyBackup = (directory: string, appVersion: string): Manifest => {
  directory = realpathSync(directory)
  const encoded: unknown = JSON.parse(readBounded(directory, 'manifest.json', 8 * 1024 * 1024).toString('utf8'))
  if (!encoded || typeof encoded !== 'object' || !('format' in encoded) || encoded.format !== BACKUP_FORMAT) throw new UnsupportedBackupError()
  const manifest = parseDto(ManifestSchema, encoded)
  if (manifest.appVersion !== appVersion) throw new Error('Unsupported backup application version')
  verifyFiles(manifest, collectBackup(directory))
  return manifest
}

/** Require the same verified bytes and reference set during validation and isolated copying. */
const verifyFiles = (manifest: Manifest, files: BackupFiles): void => {
  if (manifest.files.length !== files.size || new Set(manifest.files.map((file): string => file.path)).size !== files.size) throw new Error('Backup file manifest mismatch')
  for (const file of manifest.files) {
    const digest = files.get(file.path)
    if (!digest || digest.bytes !== file.bytes || digest.sha256 !== file.sha256) throw new Error('Backup hash mismatch')
  }
}

/** Restore only into a fresh quarantine; credentials, directory grants and execution ownership are never activated. */
export const restoreBackup = (source: string, parent: string, identity: LocalIdentity, appVersion: string): string => {
  const manifest = verifyBackup(source, appVersion)
  if (manifest.identity.profileId !== identity.profileId) throw new Error('Open the original profile before restoring')
  const destination = writeBackup(source, parent, manifest.identity, appVersion, manifest)
  writeFileSync(
    join(destination, 'RESTORE-REQUIRES-REVIEW.json'),
    JSON.stringify({ requiresOwnerReview: true, executionEnabled: false, originalDevice: manifest.identity.deviceId, currentDevice: identity.deviceId }),
    { flag: 'wx', mode: 0o600, flush: true },
  )
  return destination
}

/** Remove only reproducible indexes and unfinished staging after writers have stopped. */
export const clearRebuildableCache = (directory: string, historyRoot = join(directory, 'sessions-v2')): void => {
  rmSync(join(directory, 'cache', 'attachments', 'request-images'), { recursive: true, force: true })
  if (existsSync(historyRoot)) {
    for (const name of readdirSync(historyRoot).filter((name) => /^storage\.json\.[\da-f-]{36}\.partial$/.test(name))) rmSync(join(historyRoot, name))
    for (const project of readdirSync(historyRoot, { withFileTypes: true }).filter((row) => row.isDirectory() && !row.isSymbolicLink()))
      for (const session of readdirSync(join(historyRoot, project.name), { withFileTypes: true }).filter((row) => row.isDirectory() && !row.isSymbolicLink())) {
        const path = join(historyRoot, project.name, session.name)
        for (const name of readdirSync(path).filter((name) => /^session\.v2\.jsonl(?:\.zstd)?(?:\.index\.json(?:\.tmp)?|\.[\da-f-]{36}\.partial)$/.test(name))) rmSync(join(path, name))
      }
  }
}
