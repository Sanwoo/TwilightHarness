/**
 * Module: resources/attachments/image-attachments-core
 * Responsibility: immutable image object/source reads, digest verification and synced file publication helpers.
 * Boundary: storage-owned image files only; references must carry a complete verified identity.
 */
import { createHash } from 'node:crypto'
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, parse } from 'node:path'
import { Type } from 'typebox'
import { canonicalJson, LocalName, parseDto } from '@workspace/shared/common'
import { type ImageAttachmentRef, ImageAttachmentRefSchema } from '@workspace/shared/capabilities'
import { type ChatImageSource, ChatImageSourceSchema } from '@workspace/shared/sessions'
import { readBounded } from '../../storage/local-files.ts'
import { syncDirectory } from '../../storage/fs-sync.ts'
import { ImageAttachmentError, imageFacts, type NormalizedImage } from './chat-image.ts'

const SourceRecordSchema = Type.Object(
  { image: ImageAttachmentRefSchema, bytes: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }), name: Type.Optional(LocalName) },
  { additionalProperties: false },
)
const synced = new Set<string>()

/** Compute the lowercase sha-256 digest of image bytes or metadata text. */
export const digest = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex')

/** Sync new directory entries up to a boundary proven by this process. */
export const prepareDirectory = (directory: string): string => {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const canonical = realpathSync.native(directory)
  if (canonical !== directory) throw new ImageAttachmentError('ATTACHMENT_WRITE_FAILED', '图片存储目录不可用。')
  let cursor = directory
  const pending: string[] = []
  while (!synced.has(cursor)) {
    syncDirectory(cursor)
    pending.push(cursor)
    if (cursor === parse(cursor).root) break
    cursor = dirname(cursor)
  }
  // A newly created child also changes its already-proven parent's directory entry.
  if (synced.has(cursor)) syncDirectory(cursor)
  pending.forEach((path) => synced.add(path))
  return canonical
}

/** Write one complete immutable-friendly file then fsync it before closing. */
export const writeComplete = (path: string, data: Buffer, immutable = true): void => {
  const fd = openSync(path, 'wx', 0o600)
  try {
    writeFileSync(fd, data)
    if (immutable) chmodSync(path, 0o444)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** Resolve a validated immutable image reference beneath its two-character object shard. */
export const attachmentObjectPath = (root: string, ref: ImageAttachmentRef): string => {
  if (!/^[a-f0-9]{64}$/.test(ref.hash) || ref.fileId !== ref.hash || ref.version !== 1 || !Number.isSafeInteger(ref.bytes) || ref.bytes < 1)
    throw new ImageAttachmentError('INVALID_ATTACHMENT_REF', '图片引用不完整或无效。')
  return join(root, 'objects', ref.hash.slice(0, 2), ref.hash)
}

/** Read and verify one immutable image object against its persisted reference. */
export const readAttachmentObject = (root: string, ref: ImageAttachmentRef): NormalizedImage => {
  const path = attachmentObjectPath(root, ref)
  try {
    const data = readBounded(dirname(path), ref.hash, ref.bytes)
    if (data.length !== ref.bytes || digest(data) !== ref.hash) throw new ImageAttachmentError('ATTACHMENT_INTEGRITY_FAILED', '图片长度或摘要与持久引用不一致，请恢复原始对象。')
    const facts = imageFacts(data)
    if (facts.mediaType !== ref.mediaType || facts.width !== ref.width || facts.height !== ref.height)
      throw new ImageAttachmentError('ATTACHMENT_INTEGRITY_FAILED', '图片内容与持久引用不一致，请恢复原始对象。')
    return { data, ...facts }
  } catch (error: unknown) {
    if (error instanceof ImageAttachmentError) throw error
    throw new ImageAttachmentError('ATTACHMENT_READ_FAILED', '持久图片缺失、被替换或无法读取，请恢复本机图片存储。')
  }
}

/** Read and verify the source receipt bound to an image attachment reference. */
export const readImageSource = (root: string, ref: ImageAttachmentRef, source: ChatImageSource): { path: string; data: Buffer; name?: string } => {
  parseDto(ChatImageSourceSchema, source)
  try {
    const data = readBounded(join(root, 'sources'), source.id, 2048)
    if (digest(data) !== source.hash) throw new Error('Image source digest mismatch')
    const record = parseDto(SourceRecordSchema, JSON.parse(data.toString()) as unknown)
    if (record.bytes !== source.bytes || canonicalJson({ ...record.image, originalDimensions: undefined }) !== canonicalJson({ ...ref, originalDimensions: undefined }))
      throw new Error('Image source identity mismatch')
    return { path: join(root, 'sources', source.id), data, ...(record.name ? { name: record.name } : {}) }
  } catch {
    throw new ImageAttachmentError('INVALID_ATTACHMENT_REF', '图片源信息缺失或不一致，请重新添加图片。')
  }
}
