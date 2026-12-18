import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, parse } from 'node:path'
import { Type } from 'typebox'
import type { ChatImageSource, ImageAttachmentRef, ImagePolicy, ModelRoute } from '@workspace/shared'
import { ImageAttachmentRefSchema } from '@workspace/shared/capabilities'
import { ChatImageSourceSchema } from '@workspace/shared/sessions'
import { parseDto, canonicalJson, LocalName, waitWithAbort } from '@workspace/shared/common'
import { imageAdmissionLimits, imageNormalization, requestImageDimensions } from '@workspace/shared/resources'
import { readBounded, writeBlob } from '../../storage/local-files.ts'
import { syncDirectory } from '../../storage/fs-sync.ts'
import {
  ImageAttachmentError,
  imageEngineVersion,
  decodeChatImage,
  imageFacts,
  normalizeChatImage,
  probeChatImage,
  transformRequestImage,
  withImageProcessing,
  type ChatImageType,
  type NormalizedImage,
} from './chat-image.ts'
interface ImageUpload {
  data: Buffer
  mediaType: ChatImageType
  name: string
}
export interface ImageAttachments {
  save: (projectId: string, images: ImageUpload[]) => Promise<{ image: ImageAttachmentRef; source: ChatImageSource; name: string }[]>
  read: (ref: ImageAttachmentRef) => NormalizedImage
  resolve: (ref: ImageAttachmentRef) => NormalizedImage & { path: string }
  exportSource: (ref: ImageAttachmentRef, source: ChatImageSource) => { path: string; data: Buffer }
  sourceName: (ref: ImageAttachmentRef, source: ChatImageSource) => string
  sourceBytes: (ref: ImageAttachmentRef, source: ChatImageSource) => number
  hostPath: (ref: ImageAttachmentRef) => string
  request: (ref: ImageAttachmentRef, route: ModelRoute, signal?: AbortSignal) => Promise<NormalizedImage>
}
const digest = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex')
const synced = new Set<string>()
const CacheRecordSchema = Type.Pick(ImageAttachmentRefSchema, ['hash', 'bytes', 'mediaType', 'width', 'height'])
const SourceRecordSchema = Type.Object(
  { image: ImageAttachmentRefSchema, bytes: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }), name: Type.Optional(LocalName) },
  { additionalProperties: false },
)
/** Sync new directory entries up to a boundary proven by this process. */
const prepareDirectory = (directory: string): string => {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const canonical = realpathSync(directory)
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
const writeComplete = (path: string, data: Buffer, immutable = true): void => {
  const fd = openSync(path, 'wx', 0o600)
  try {
    writeFileSync(fd, data)
    if (immutable) chmodSync(path, 0o444)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** Profile-wide immutable objects outlive Sessions; cache files may be removed and rebuilt. */
export const createImageAttachments = (root: string, cache: string): ImageAttachments => {
  const inflight = new Map<string, { promise: Promise<NormalizedImage>; waiters: number; abort: AbortController }>()
  const objectPath = (ref: ImageAttachmentRef): string => {
    if (!/^[a-f0-9]{64}$/.test(ref.hash) || ref.fileId !== ref.hash || ref.version !== 1 || !Number.isSafeInteger(ref.bytes) || ref.bytes < 1)
      throw new ImageAttachmentError('INVALID_ATTACHMENT_REF', '图片引用不完整或无效。')
    return join(root, 'objects', ref.hash.slice(0, 2), ref.hash)
  }
  const read = (ref: ImageAttachmentRef): NormalizedImage => {
    const path = objectPath(ref)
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
  const readSource = (ref: ImageAttachmentRef, source: ChatImageSource): { path: string; data: Buffer; name?: string } => {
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
  const exportSource: ImageAttachments['exportSource'] = (ref, source) => {
    const { path, data } = readSource(ref, source)
    return { path, data }
  }
  return {
    read,
    resolve: (ref) => ({ ...read(ref), path: objectPath(ref) }),
    exportSource,
    sourceName: (ref, source) => readSource(ref, source).name ?? `图片 ${ref.hash.slice(0, 8)}`,
    sourceBytes: (ref, source) => {
      exportSource(ref, source)
      return source.bytes
    },
    // Request projection has already verified this immutable object inside the processing queue.
    hostPath: objectPath,
    save: async (projectId, images) => {
      if (images.length > imageAdmissionLimits.count) throw new ImageAttachmentError('TOO_MANY_IMAGES', '每条消息最多 20 张图片。')
      if (images.reduce((sum, image) => sum + image.data.length, 0) > imageAdmissionLimits.messageBytes) throw new ImageAttachmentError('MESSAGE_IMAGES_TOO_LARGE', '图片源文件合计最多 200 MiB。')
      // Validate and normalize the whole batch before publishing any object or user message.
      const pending = await Promise.all(images.map(async (image) => ({ output: await normalizeChatImage(image.data, image.mediaType), sourceBytes: image.data.byteLength, name: image.name })))
      return pending.map(({ output, sourceBytes, name: uploadedName }) => {
        const hash = digest(output.data)
        const name =
          uploadedName
            .replace(/[\p{Cc}/\\]/gu, '_')
            .slice(0, 160)
            .trim() || `图片 ${hash.slice(0, 8)}`
        const ref: ImageAttachmentRef = {
          kind: 'image',
          projectId,
          fileId: hash,
          version: 1,
          hash,
          bytes: output.data.length,
          mediaType: output.mediaType,
          width: output.width,
          height: output.height,
          ...(output.originalDimensions ? { originalDimensions: output.originalDimensions } : {}),
        }
        const path = objectPath(ref)
        const directory = prepareDirectory(dirname(path))
        if (existsSync(path)) {
          read(ref)
          syncDirectory(directory)
        } else {
          const temporary = join(directory, `${randomUUID()}.partial`)
          try {
            writeComplete(temporary, output.data)
            try {
              linkSync(temporary, path)
            } catch (error: unknown) {
              if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
            }
            syncDirectory(directory)
            read(ref)
          } finally {
            if (existsSync(temporary)) unlinkSync(temporary)
          }
        }
        // Source size belongs to this upload, even when its normalized object already exists.
        try {
          const sources = prepareDirectory(join(root, 'sources'))
          const receipt = writeBlob(sources, Buffer.from(JSON.stringify({ image: ref, bytes: sourceBytes, name })))
          syncDirectory(sources)
          return { image: ref, source: { id: receipt.id, hash: receipt.hash, bytes: sourceBytes }, name }
        } catch {
          throw new ImageAttachmentError('ATTACHMENT_WRITE_FAILED', '图片源信息保存失败，请重新添加图片后重试。')
        }
      })
    },
    request: async (ref, route, signal) => {
      signal?.throwIfAborted()
      if (!route.input.includes('image')) throw new ImageAttachmentError('MODEL_IMAGE_UNSUPPORTED', '当前模型不支持图片，请选择支持图片的模型。')
      // Routes can declare exact budgets; defaults also bound Anthropic's smaller raster tier.
      const policy: ImagePolicy = route.imagePolicy ?? (route.api === 'anthropic-messages' ? { maxPixels: 1_150_000, maxDimension: 1568, maxBytes: 4 * 1024 * 1024 } : imageNormalization)
      const target = requestImageDimensions(ref.width, ref.height, policy)
      const key = digest(
        canonicalJson({
          version: 'request-image-v3',
          sharpVersion: await imageEngineVersion(),
          hash: ref.hash,
          route: [route.api, route.provider, route.id, route.baseURL],
          policy,
          target,
          qualities: [85, 75, 60],
          webpEffort: 0,
          colourspace: 'srgb',
        }),
      )
      signal?.throwIfAborted()
      const identity = canonicalJson([key, ref])
      let operation = inflight.get(identity)
      if (!operation) {
        const abort = new AbortController()
        const promise = Promise.resolve().then(() =>
          withImageProcessing(async (): Promise<NormalizedImage> => {
            abort.signal.throwIfAborted()
            const source = read(ref)
            const directory = join(cache, 'request-images', key.slice(0, 2))
            const path = join(directory, key)
            const sourceFacts = await decodeChatImage(source.data)
            if (target.width === source.width && target.height === source.height && source.data.length <= policy.maxBytes) return source
            try {
              const record = parseDto(CacheRecordSchema, JSON.parse(readBounded(directory, `${key}.json`, 1024).toString()) as unknown)
              // The quality target is soft; the recorded size and digest verify an exhausted ladder too.
              const data = readBounded(directory, key, record.bytes)
              const facts = await probeChatImage(data)
              if (
                digest(data) === record.hash &&
                data.length === record.bytes &&
                facts.mediaType === record.mediaType &&
                facts.width === record.width &&
                facts.height === record.height &&
                facts.width <= target.width &&
                facts.height <= target.height &&
                facts.width * facts.height <= policy.maxPixels &&
                Math.max(facts.width, facts.height) <= policy.maxDimension &&
                !facts.animated &&
                !facts.metadata &&
                facts.depth === 'uchar' &&
                facts.space === 'srgb' &&
                (facts.hasAlpha === sourceFacts.hasAlpha || (sourceFacts.hasAlpha && !facts.hasAlpha && facts.mediaType === 'image/webp'))
              )
                return { data, mediaType: facts.mediaType, width: facts.width, height: facts.height }
            } catch {
              /* Cache entries are disposable; a miss or integrity failure regenerates them. */
            }
            const output = await transformRequestImage(source, policy, sourceFacts)
            prepareDirectory(directory)
            const temporary = `${path}.${randomUUID()}.partial`
            const metadata = `${temporary}.json`
            try {
              writeComplete(temporary, output.data, false)
              writeComplete(
                metadata,
                Buffer.from(JSON.stringify({ hash: digest(output.data), bytes: output.data.length, mediaType: output.mediaType, width: output.width, height: output.height })),
                false,
              )
              renameSync(temporary, path)
              renameSync(metadata, `${path}.json`)
            } finally {
              if (existsSync(temporary)) unlinkSync(temporary)
              if (existsSync(metadata)) unlinkSync(metadata)
            }
            return output
          }),
        )
        operation = { promise, waiters: 0, abort }
        inflight.set(identity, operation)
        void promise
          .finally(() => {
            if (inflight.get(identity) === operation) inflight.delete(identity)
          })
          .catch((): void => {})
      }
      const shared = operation
      shared.waiters++
      return waitWithAbort(shared.promise, signal).finally(() => {
        shared.waiters--
        if (shared.waiters === 0) {
          shared.abort.abort()
          if (inflight.get(identity) === shared) inflight.delete(identity)
        }
      })
    },
  }
}
