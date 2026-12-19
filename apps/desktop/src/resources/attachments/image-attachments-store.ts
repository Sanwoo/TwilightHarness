/**
 * Module: resources/attachments/image-attachments-store
 * Responsibility: store, verify and serve immutable image objects and source receipts for one profile.
 * Boundary: image storage layout and retained references owned by this profile; request caches are disposable.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, linkSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { type ImageAttachmentRef, type ModelRoute } from '@workspace/shared/capabilities'
import { imageAdmissionLimits } from '@workspace/shared/resources'
import type { ChatImageSource } from '@workspace/shared/sessions'
import { writeBlob } from '../../storage/local-files.ts'
import { syncDirectory } from '../../storage/fs-sync.ts'
import { ImageAttachmentError, normalizeChatImage, type ChatImageType, type NormalizedImage } from './chat-image.ts'
import { attachmentObjectPath, digest, prepareDirectory, readAttachmentObject, readImageSource, writeComplete } from './image-attachments-core.ts'
import { requestImageAttachment, type ImageAttachmentInflight } from './image-attachments-request.ts'

interface ImageUpload {
  data: Buffer
  mediaType: ChatImageType
  name: string
}

/** Profile-owned immutable image objects and source receipts. */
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

const storeNormalizedImage = (
  root: string,
  projectId: string,
  output: NormalizedImage,
  sourceBytes: number,
  uploadedName: string,
): { image: ImageAttachmentRef; source: ChatImageSource; name: string } => {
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
  const path = attachmentObjectPath(root, ref)
  const directory = prepareDirectory(dirname(path))
  if (existsSync(path)) {
    readAttachmentObject(root, ref)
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
      readAttachmentObject(root, ref)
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
}

const saveImageAttachments = async (root: string, projectId: string, images: ImageUpload[]): Promise<{ image: ImageAttachmentRef; source: ChatImageSource; name: string }[]> => {
  if (images.length > imageAdmissionLimits.count) throw new ImageAttachmentError('TOO_MANY_IMAGES', '每条消息最多 20 张图片。')
  if (images.reduce((sum, image) => sum + image.data.length, 0) > imageAdmissionLimits.messageBytes) throw new ImageAttachmentError('MESSAGE_IMAGES_TOO_LARGE', '图片源文件合计最多 200 MiB。')
  // Validate and normalize the whole batch before publishing any object or user message.
  const pending = await Promise.all(images.map(async (image) => ({ output: await normalizeChatImage(image.data, image.mediaType), sourceBytes: image.data.byteLength, name: image.name })))
  return pending.map(({ output, sourceBytes, name }) => storeNormalizedImage(root, projectId, output, sourceBytes, name))
}

/** Create one profile-owned immutable image attachment store. */
export const createImageAttachmentsStore = (root: string, cache: string): ImageAttachments => {
  const inflight: ImageAttachmentInflight = new Map()
  return {
    read: (ref) => readAttachmentObject(root, ref),
    resolve: (ref) => ({ ...readAttachmentObject(root, ref), path: attachmentObjectPath(root, ref) }),
    exportSource: (ref, source) => {
      const { path, data } = readImageSource(root, ref, source)
      return { path, data }
    },
    sourceName: (ref, source) => readImageSource(root, ref, source).name ?? `图片 ${ref.hash.slice(0, 8)}`,
    sourceBytes: (ref, source) => {
      readImageSource(root, ref, source)
      return source.bytes
    },
    // Request projection has already verified this immutable object inside the processing queue.
    hostPath: (ref) => attachmentObjectPath(root, ref),
    save: (projectId, images) => saveImageAttachments(root, projectId, images),
    request: (ref, route, signal) => requestImageAttachment(root, cache, inflight, ref, route, signal),
  }
}
