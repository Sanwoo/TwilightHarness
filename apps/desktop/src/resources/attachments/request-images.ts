import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { ImageContent, TextContent } from '@earendil-works/pi-ai'
import type { ImageAttachmentRef, ModelRoute } from '@workspace/shared'
import { canonicalJson, parseDto } from '@workspace/shared/common'
import { ImageAttachmentRefSchema } from '@workspace/shared/capabilities'
import type { PiResources } from '../../execution/agent/pi-resources.ts'

import { ImageAttachmentError, type NormalizedImage } from './chat-image.ts'

type Resources = Pick<PiResources, 'imageExecutionPath' | 'requestImageAttachment'>

// Bound the request transport independently of policies for admitting new source uploads.
const requestImageByteLimit = 200 * 1024 * 1024
export type StoredImageContent = ImageContent & { data: ''; mimeType: ImageAttachmentRef['mediaType']; ref: ImageAttachmentRef }
/** Pi retains this reference in its transcript; pixels exist only in the provider projection. */
export const storedImageContent = (ref: ImageAttachmentRef): StoredImageContent => ({ type: 'image', data: '', mimeType: ref.mediaType, ref })
export const storedImageReference = (image: ImageContent): ImageAttachmentRef => {
  if (!('ref' in image) || image.data !== '') throw new ImageAttachmentError('INVALID_ATTACHMENT_REF', '图片内容必须使用完整 Host 引用。')
  return parseDto(ImageAttachmentRefSchema, image.ref)
}

/** Materialize a request-local copy after Host authorization, without mutating persisted history. */
export const projectRequestImages = async (resources: Resources, projectId: string, messages: AgentMessage[], route: ModelRoute, signal?: AbortSignal): Promise<AgentMessage[]> => {
  let totalBytes = 0
  const prepared = new Map<string, Promise<Omit<NormalizedImage, 'data'> & { bytes: number; data: string; path: string | undefined }>>()
  return Promise.all(
    messages.map(async (message): Promise<AgentMessage> => {
      if ((message.role !== 'user' && message.role !== 'toolResult') || typeof message.content === 'string') return message
      const blocks = await Promise.all(
        message.content.map(async (part): Promise<(TextContent | ImageContent)[]> => {
          if (part.type !== 'image') return [part]
          const ref = storedImageReference(part)
          const id = canonicalJson(ref)
          let pending = prepared.get(id)
          if (!pending) {
            pending = (async () => {
              const { data, ...image } = await resources.requestImageAttachment(projectId, ref, route, signal)
              return { ...image, bytes: data.length, data: data.toString('base64'), path: resources.imageExecutionPath?.(projectId, ref) }
            })()
            prepared.set(id, pending)
          }
          const image = await pending
          totalBytes += image.bytes
          if (totalBytes > requestImageByteLimit) throw new ImageAttachmentError('REQUEST_IMAGES_TOO_LARGE', '当前请求的图片总量超过 200 MiB，请先压缩较早的图片上下文。')
          const original = ref.originalDimensions ?? ref
          return [
            {
              type: 'text',
              text: JSON.stringify({
                image: {
                  hash: ref.hash,
                  mediaType: image.mediaType,
                  bytes: image.bytes,
                  width: image.width,
                  height: image.height,
                  normalizedWidth: ref.width,
                  normalizedHeight: ref.height,
                  normalizedMediaType: ref.mediaType,
                  normalizedBytes: ref.bytes,
                  originalWidth: original.width,
                  originalHeight: original.height,
                  readOnlyPath: image.path ?? null,
                  note: `The normalized copy is read-only and may be resized or re-encoded; source format and byte size may differ. Multiply request-preview coordinates by ${(ref.width / image.width).toFixed(2)} (x) and ${(ref.height / image.height).toFixed(2)} (y) for the normalized copy. Copy to a writable .${ref.mediaType === 'image/jpeg' ? 'jpg' : ref.mediaType.slice(6)} file before editing.`,
                },
              }),
            },
            { type: 'image', data: image.data, mimeType: image.mediaType },
          ]
        }),
      )
      return { ...message, content: blocks.flat() }
    }),
  )
}
