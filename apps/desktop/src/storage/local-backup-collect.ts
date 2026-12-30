/**
 * Module: storage/local-backup-collect
 * Responsibility: collect and schema-validate committed profile stores, session journals and referenced blobs.
 * Boundary: read-only traversal over a quiesced profile; callers decide backup placement and restore quarantine.
 */
import { exact, type BlobRef, BlobRefSchema, matchesSchema, parseDto } from '@workspace/shared/common'
import { type ImageAttachmentRef, ImageAttachmentRefSchema } from '@workspace/shared/capabilities'
import { ChatFileSchema, parseChatDocument } from '@workspace/shared/sessions'
import { TaskStateSchema } from '@workspace/shared/tasks'
import { ScheduleDiskStateSchema, ScheduleHistoryStateSchema } from '@workspace/shared/schedules'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { Type, type TSchema } from 'typebox'
import { validateSchedules } from '../automation/schedules/schedule-storage.ts'
import { validateScheduleHistory } from '../automation/schedules/schedule-history-storage.ts'
import { createImageAttachments } from '../resources/attachments/image-attachments.ts'
import { ConversationStateSchema, SavedChatDraftSchema, SavedChatInputSchema } from '../sessions/conversation-schema.ts'
import { ActorCheckpointSchema, PersistedTaskSchema } from '../sessions/session-task-store.ts'
import { ForkRecordSchema, ForkSeedSchema } from '../sessions/history-pin.ts'
import { openSessionJournal } from '../sessions/session-journal.ts'
import { parseEnvelopeState, parseSnapshotState } from './envelope.ts'
import { checkedPath, readBlob, readBounded } from './local-files.ts'
import { normalizeExecutionSettingsState, normalizePreferencesState, ProjectsStateSchema, type ProjectsState } from './profile-storage-schema.ts'

type FileDigest = { bytes: number; sha256: string }

/** Collected backup files mapped from normalized relative path to byte count and digest. */
export type BackupFiles = Map<string, FileDigest>

const maxBackupBytes = 512 * 1024 * 1024
const maxBackupFiles = 50000

interface BackupCollectContext {
  directory: string
  files: BackupFiles
  images: ReturnType<typeof createImageAttachments>
  inspected: Set<string>
  imageRefs: Map<string, ImageAttachmentRef>
  visit: (path: string, bytes: Buffer) => void
  total: number
}

/** Validate one exact current persist envelope without migrating or modifying its source. */
const backupState = (bytes: Buffer, schema: TSchema, version: number): unknown => parseEnvelopeState(JSON.parse(bytes.toString('utf8')), version, schema)

const backupValidatedState = (bytes: Buffer, version: number, validate: (raw: unknown) => unknown): unknown => parseSnapshotState(JSON.parse(bytes.toString('utf8')), version, validate)

/** Collect schema-validated blob references only; arbitrary object strings never become copy paths. */
const backupReferences = (value: unknown): BlobRef[] => {
  if (!value || typeof value !== 'object') return []
  if ('id' in value && 'hash' in value && 'bytes' in value && Object.keys(value).length === 3) return [parseDto(BlobRefSchema, value)]
  return Object.entries(value).flatMap(([key, entry]) => (key === 'imageSource' ? [] : backupReferences(entry)))
}

/** Keep only hashes in memory; callers consume each verified file before its bytes are released. */
const retainBackupFile = (ctx: BackupCollectContext, path: string, bytes: Buffer): void => {
  const digest = { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  const prior = ctx.files.get(path)
  if (prior) {
    if (prior.bytes !== digest.bytes || prior.sha256 !== digest.sha256) throw new Error('Conflicting backup reference')
    return
  }
  ctx.total += bytes.length
  if (ctx.total > maxBackupBytes || ctx.files.size >= maxBackupFiles) throw new Error('Backup exceeds bounded export size')
  ctx.files.set(path, digest)
  ctx.visit(path, bytes)
}

/** Retain exact bytes after bounded envelope validation. */
const storeBackupFile = (ctx: BackupCollectContext, name: string, schema: TSchema, version = 1): unknown => {
  const bytes = readBounded(ctx.directory, name, 1024 * 1024)
  const value = backupState(bytes, schema, version)
  retainBackupFile(ctx, name, bytes)
  return value
}

/** Retain exact bytes after validating with a domain normalizer that ignores retired fields. */
const storeValidatedBackupFile = (ctx: BackupCollectContext, name: string, version: number, validate: (raw: unknown) => unknown): unknown => {
  const bytes = readBounded(ctx.directory, name, 1024 * 1024)
  const value = backupValidatedState(bytes, version, validate)
  retainBackupFile(ctx, name, bytes)
  return value
}

const readBackupBlob = (ctx: BackupCollectContext, project: string, ref: BlobRef): Buffer => readBlob(checkedPath(ctx.directory, `artifacts/${project}`), ref)

const collectImageAttachment = (ctx: BackupCollectContext, project: string, value: object): boolean => {
  if (!('kind' in value && value.kind === 'image' && 'fileId' in value)) return false
  const ref = parseDto(ImageAttachmentRefSchema, value)
  if (ref.projectId !== project) throw new Error('Backup image ownership mismatch')
  const prior = ctx.imageRefs.get(ref.hash)
  if (prior && (prior.bytes !== ref.bytes || prior.mediaType !== ref.mediaType || prior.width !== ref.width || prior.height !== ref.height)) throw new Error('Conflicting backup image')
  if (!prior) {
    const image = ctx.images.resolve(ref)
    retainBackupFile(ctx, relative(ctx.directory, image.path).split('\\').join('/'), image.data)
    ctx.imageRefs.set(ref.hash, ref)
  }
  return true
}

/** Only structured image identities supply paths; text and user-provided path strings are never followed. */
const collectImages = (ctx: BackupCollectContext, project: string, value: unknown): void => {
  if (!value || typeof value !== 'object') return
  if (collectImageAttachment(ctx, project, value)) return
  if (collectChatFileImages(ctx, project, value)) return
  Object.values(value).forEach((entry) => collectImages(ctx, project, entry))
}

const collectChatFileImages = (ctx: BackupCollectContext, project: string, value: object): boolean => {
  if (!('image' in value) || !value.image || !matchesSchema(ChatFileSchema, value)) return false
  collectImages(ctx, project, value.image)
  if (value.imageSource) {
    const source = ctx.images.exportSource(value.image, value.imageSource)
    retainBackupFile(ctx, relative(ctx.directory, source.path).split('\\').join('/'), source.data)
  }
  return true
}

const inspectBackupText = (ctx: BackupCollectContext, project: string, text: string): void => {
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
      collectImages(ctx, project, message)
    }
    return
  }
  collectImages(ctx, project, decoded)
}

const inspectContextEntry = (ctx: BackupCollectContext, project: string, key: string, entry: unknown): boolean => {
  if (key !== 'context' || !Array.isArray(entry) || !entry.every((ref) => matchesSchema(BlobRefSchema, ref))) return false
  const refs = entry as BlobRef[]
  const identity = `${project}/context/${refs.map((ref) => ref.hash).join(':')}`
  if (!ctx.inspected.has(identity)) {
    ctx.inspected.add(identity)
    inspectBackupText(ctx, project, refs.map((ref) => readBackupBlob(ctx, project, ref).toString('utf8')).join(''))
  }
  return true
}

const inspectBlobEntry = (ctx: BackupCollectContext, project: string, key: string, entry: unknown): boolean => {
  if (!['messages', 'result', 'response', 'payload', 'pendingInputs'].includes(key)) return false
  for (const ref of backupReferences(entry)) {
    const identity = `${project}/${ref.id}`
    if (ctx.inspected.has(identity)) continue
    ctx.inspected.add(identity)
    inspectBackupText(ctx, project, readBackupBlob(ctx, project, ref).toString('utf8'))
  }
  return true
}

const inspectSnapshotEntry = (ctx: BackupCollectContext, project: string, key: string, entry: unknown): boolean => {
  if (!(key === 'snapshot' || key === 'seed') || !matchesSchema(BlobRefSchema, entry)) return false
  const identity = `${project}/${entry.id}`
  if (!ctx.inspected.has(identity)) {
    ctx.inspected.add(identity)
    const snapshot = parseDto(key === 'snapshot' ? TaskStateSchema : ForkSeedSchema, JSON.parse(readBackupBlob(ctx, project, entry).toString('utf8')) as unknown)
    collectBackupValue(ctx, project, snapshot)
  }
  return true
}

const inspectBackupValue = (ctx: BackupCollectContext, project: string, value: unknown): void => {
  if (!value || typeof value !== 'object') return
  for (const [key, entry] of Object.entries(value)) {
    if (inspectContextEntry(ctx, project, key, entry)) continue
    if (inspectBlobEntry(ctx, project, key, entry)) continue
    if (inspectSnapshotEntry(ctx, project, key, entry)) continue
    inspectBackupValue(ctx, project, entry)
  }
}

/** Copy a verified immutable reference from its actual project namespace. */
const collectBackupValue = (ctx: BackupCollectContext, project: string, value: unknown, structured = true): void => {
  for (const ref of backupReferences(value)) {
    const path = `artifacts/${project}/${ref.id}`
    const prior = ctx.files.get(path)
    if (prior) {
      if (prior.bytes !== ref.bytes || prior.sha256 !== ref.hash) throw new Error('Conflicting backup reference')
      continue
    }
    retainBackupFile(ctx, path, readBackupBlob(ctx, project, ref))
  }
  if (structured) {
    collectImages(ctx, project, value)
    inspectBackupValue(ctx, project, value)
  }
}

const collectProfileStores = (ctx: BackupCollectContext): ProjectsState => {
  const projects = parseDto(
    ProjectsStateSchema,
    existsSync(join(ctx.directory, 'projects.json')) ? storeBackupFile(ctx, 'projects.json', ProjectsStateSchema, 2) : { revision: 0, sequence: 0, projects: [] },
  )
  if (existsSync(join(ctx.directory, 'schedules.json'))) {
    const bytes = readBounded(ctx.directory, 'schedules.json', 16 * 1024 * 1024)
    validateSchedules(backupState(bytes, ScheduleDiskStateSchema, 1))
    retainBackupFile(ctx, 'schedules.json', bytes)
  }
  if (existsSync(join(ctx.directory, 'schedule-history.json'))) {
    const bytes = readBounded(ctx.directory, 'schedule-history.json', 16 * 1024 * 1024)
    const history = validateScheduleHistory(backupState(bytes, ScheduleHistoryStateSchema, 1))
    const projectIds = new Set(projects.projects.map((project) => project.id))
    if (history.records.some((record) => !projectIds.has(record.projectId))) throw new Error('Backup schedule history ownership mismatch')
    retainBackupFile(ctx, 'schedule-history.json', bytes)
  }
  if (existsSync(join(ctx.directory, 'execution-settings.json'))) storeValidatedBackupFile(ctx, 'execution-settings.json', 1, normalizeExecutionSettingsState)
  if (existsSync(join(ctx.directory, 'ui-preferences.json'))) storeValidatedBackupFile(ctx, 'ui-preferences.json', 1, normalizePreferencesState)
  return projects
}

const collectJournalFiles = (ctx: BackupCollectContext, projects: ProjectsState, historyRoot?: string): void => {
  const root = historyRoot ?? join(ctx.directory, 'sessions-v2')
  const encoding = existsSync(join(root, 'storage.json'))
    ? parseDto(Type.Object({ version: Type.Literal(2), compression: Type.Enum(['none', 'zstd']) }, exact), JSON.parse(readBounded(root, 'storage.json', 1024).toString('utf8')) as unknown).compression
    : 'zstd'
  const journal = openSessionJournal(ctx.directory, undefined, { root, compression: encoding })
  const projectIds = new Set(projects.projects.map((project) => project.id))
  journal.visit((key, value): void => {
    if (key === 'fork:seed') {
      const fork = parseDto(ForkRecordSchema, value)
      collectBackupValue(ctx, fork.task.projectId, fork)
    } else if (key.startsWith('task:')) {
      const task = parseDto(PersistedTaskSchema, value)
      if (key !== `task:${task.taskId}/${task.version}` || !projectIds.has(task.projectId)) throw new Error('Backup task ownership mismatch')
      collectBackupValue(ctx, task.projectId, task)
    } else if (key.startsWith('actor:')) {
      const actor = parseDto(ActorCheckpointSchema, value)
      if (!projectIds.has(actor.projectId)) throw new Error('Backup actor ownership mismatch')
      collectBackupValue(ctx, actor.projectId, actor)
    } else if (key.startsWith('draft:') || key.startsWith('input:')) {
      const saved = key.startsWith('input:') ? (value as { input: unknown }).input : value
      const checked = key.startsWith('input:') ? parseDto(SavedChatInputSchema, saved) : parseDto(SavedChatDraftSchema, saved)
      if (!projectIds.has(checked.projectId)) throw new Error('Backup chat ownership mismatch')
      collectBackupValue(ctx, checked.projectId, checked.blob, false)
      collectImages(ctx, checked.projectId, parseChatDocument(JSON.parse(readBackupBlob(ctx, checked.projectId, checked.blob).toString('utf8')) as unknown))
    } else if (key.startsWith('conversation:')) {
      const conversation = parseDto(ConversationStateSchema, value)
      if (!projectIds.has(conversation.projectId)) throw new Error('Backup conversation ownership mismatch')
    }
  })
  if (existsSync(join(journal.root, 'storage.json'))) retainBackupFile(ctx, 'sessions-v2/storage.json', readBounded(journal.root, 'storage.json', 1024))
  for (const path of journal.files()) {
    const name = relative(journal.root, path)
    retainBackupFile(ctx, `sessions-v2/${name}`, readBounded(journal.root, name, maxBackupBytes))
  }
}

/** Read only committed stores and all their referenced files from an already quiesced profile scope. */
export const collectBackup = (directory: string, visit: (path: string, bytes: Buffer) => void = (): void => {}, historyRoot?: string): BackupFiles => {
  const ctx: BackupCollectContext = {
    directory,
    files: new Map(),
    images: createImageAttachments(join(directory, 'attachments/v1'), join(directory, 'cache')),
    inspected: new Set(),
    imageRefs: new Map(),
    visit,
    total: 0,
  }
  const projects = collectProfileStores(ctx)
  for (const project of projects.projects) collectBackupValue(ctx, project.id, project, false)
  collectJournalFiles(ctx, projects, historyRoot)
  return ctx.files
}
