import type { ImageAttachmentRef } from '@workspace/shared/capabilities'
import { type ImageMediaType, type ImagePolicy, imageAdmissionLimits, imageDimensions, imageNormalization, requestImageDimensions } from '@workspace/shared/resources'
import type { Metadata, Sharp } from 'sharp'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'

export type ChatImageType = ImageMediaType
export class ImageAttachmentError extends LocalOperationError {
  readonly code: string
  constructor(code: string, message: string) {
    super(`${code}: ${message}`)
    this.code = code
  }
}
export interface ImageFacts {
  mediaType: ChatImageType
  width: number
  height: number
}
export interface NormalizedImage extends ImageFacts, Pick<ImageAttachmentRef, 'originalDimensions'> {
  data: Buffer
}
interface DecodedImage extends ImageFacts {
  animated: boolean
  metadata: boolean
  depth: string
  space: string
  hasAlpha: boolean
}
let engine: Promise<typeof import('sharp').default> | undefined
/** Native image resources are initialized only when an image is actually processed. */
const loadSharp = async (): Promise<typeof import('sharp').default> => {
  engine ??= import('sharp')
    .then((module) => module.default)
    .catch((): never => {
      engine = undefined
      throw new ImageAttachmentError('IMAGE_ENGINE_UNAVAILABLE', '图片处理组件不可用。请修复或重新安装当前平台的应用后重试。')
    })
  return engine
}
export const imageEngineVersion = async (): Promise<string> => (await loadSharp()).versions.sharp

let processing = 0
const waiting: (() => void)[] = []
/** Share one FIFO limit between source normalization and request transformations. */
export const withImageProcessing = async <T>(operation: () => Promise<T>): Promise<T> => {
  if (processing >= 2) await new Promise<void>((resolve) => waiting.push(resolve))
  else processing++
  try {
    return await operation()
  } finally {
    const next = waiting.shift()
    if (next) next()
    else processing--
  }
}

const pngSignature = '\x89PNG\r\n\x1a\n'
const jpegFrameMarkers = new Set([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207])
const gifHeader = /^GIF8[79]a$/u

const pngFacts = (bytes: Buffer): ImageFacts | undefined => {
  if (bytes.length >= 24 && bytes.toString('latin1', 0, 8) === pngSignature && bytes.toString('ascii', 12, 16) === 'IHDR')
    return { mediaType: 'image/png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  return undefined
}

const gifFacts = (bytes: Buffer): ImageFacts | undefined => {
  if (bytes.length >= 10 && gifHeader.test(bytes.toString('ascii', 0, 6))) return { mediaType: 'image/gif', width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) }
  return undefined
}

const webpFacts = (bytes: Buffer): ImageFacts | undefined => {
  if (!(bytes.length >= 20 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')) return undefined
  let offset = 12
  while (offset + 8 <= bytes.length) {
    const tag = bytes.toString('ascii', offset, offset + 4)
    const size = bytes.readUInt32LE(offset + 4)
    const start = offset + 8
    if (start + size > bytes.length) break
    if (tag === 'VP8X' && size >= 10) return { mediaType: 'image/webp', width: bytes.readUIntLE(start + 4, 3) + 1, height: bytes.readUIntLE(start + 7, 3) + 1 }
    if (tag === 'VP8 ' && size >= 10 && bytes.toString('hex', start + 3, start + 6) === '9d012a')
      return { mediaType: 'image/webp', width: bytes.readUInt16LE(start + 6) & 0x3fff, height: bytes.readUInt16LE(start + 8) & 0x3fff }
    if (tag === 'VP8L' && size >= 5 && bytes[start] === 47) {
      const bits = bytes.readUInt32LE(start + 1)
      return { mediaType: 'image/webp', width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
    }
    offset = start + size + (size % 2)
  }
  return undefined
}

const jpegFacts = (bytes: Buffer): ImageFacts | undefined => {
  if (!(bytes[0] === 255 && bytes[1] === 216)) return undefined
  let offset = 2
  while (offset + 4 <= bytes.length) {
    if (bytes[offset++] !== 255) break
    while (bytes[offset] === 255) offset++
    const marker = bytes[offset++]!
    if (marker === 217 || marker === 218 || offset + 2 > bytes.length) break
    const length = bytes.readUInt16BE(offset)
    if (length < 2 || offset + length > bytes.length) break
    if (jpegFrameMarkers.has(marker) && length >= 7) return { mediaType: 'image/jpeg', height: bytes.readUInt16BE(offset + 3), width: bytes.readUInt16BE(offset + 5) }
    offset += length
  }
  return undefined
}

/** Probe digest-verified objects without reapplying today's write policy or decoding their raster. */
export const imageFacts = (bytes: Buffer): ImageFacts => {
  const facts = pngFacts(bytes) ?? gifFacts(bytes) ?? webpFacts(bytes) ?? jpegFacts(bytes)
  if (facts) return facts
  throw new ImageAttachmentError('INVALID_IMAGE', '图片格式或尺寸无效。支持 PNG、JPEG、WebP、GIF。')
}
export const validateChatImage = (bytes: Buffer, mediaType: ChatImageType): { width: number; height: number } => {
  const facts = imageFacts(bytes)
  if (facts.mediaType !== mediaType || !facts.width || !facts.height) throw new ImageAttachmentError('IMAGE_TYPE_MISMATCH', '图片内容与声明的格式不一致。')
  return { width: facts.width, height: facts.height }
}

export const decodeChatImage = async (data: Buffer, source = false): Promise<DecodedImage> => {
  const sharp = await loadSharp()
  try {
    const image = sharp(data, { failOn: 'error', limitInputPixels: false })
    const facts = imageFacts(data)
    const metadata: Metadata = await image.metadata()
    const transposed = (metadata.orientation ?? 0) >= 5
    const width = transposed ? metadata.height : metadata.width
    const height = transposed ? metadata.width : metadata.height
    if (source && width * height > imageAdmissionLimits.pixels) throw new ImageAttachmentError('IMAGE_TOO_MANY_PIXELS', '图片最多 6400 万像素。')
    if (source && Math.max(width, height) > imageAdmissionLimits.dimension) throw new ImageAttachmentError('IMAGE_DIMENSION_TOO_LARGE', '图片单边最多 65535 像素。')
    await image.raw().toBuffer()
    return {
      mediaType: facts.mediaType,
      width,
      height,
      ...imageMetadata(metadata),
    }
  } catch (error: unknown) {
    if (error instanceof ImageAttachmentError) throw error
    throw new ImageAttachmentError('INVALID_IMAGE', '图片无法完整解码，请重新选择有效图片。')
  }
}

/** Cache validation probes the exact facts without allocating a decoded raster. */
export const probeChatImage = async (data: Buffer): Promise<DecodedImage> => {
  const sharp = await loadSharp()
  const metadata = await sharp(data, { failOn: 'error', limitInputPixels: false }).metadata()
  return {
    ...imageFacts(data),
    ...imageMetadata(metadata),
  }
}

const imageMetadata = (metadata: Metadata): Omit<DecodedImage, keyof ImageFacts> => ({
  animated: (metadata.pages ?? 1) > 1,
  metadata: !!(metadata.exif || metadata.xmp || metadata.iptc || metadata.icc || metadata.hasProfile || metadata.tifftagPhotoshop || metadata.comments || metadata.orientation !== undefined),
  depth: metadata.depth,
  space: metadata.space,
  hasAlpha: metadata.hasAlpha,
})

const encode = async (pipeline: Sharp, hasAlpha: boolean, maxBytes: number): Promise<NormalizedImage> => {
  let smallest: NormalizedImage | undefined
  for (const quality of [85, 75, 60]) {
    const candidate = pipeline.clone()
    const { data, info } = await (hasAlpha ? candidate.webp({ quality, effort: 0 }) : candidate.jpeg({ quality })).toBuffer({ resolveWithObject: true })
    const result: NormalizedImage = { data, mediaType: hasAlpha ? 'image/webp' : 'image/jpeg', width: info.width, height: info.height }
    if (data.length <= maxBytes) return result
    if (!smallest || data.length < smallest.data.length) smallest = result
  }
  return smallest!
}
const verifyOutput = async (output: NormalizedImage, alpha: boolean | undefined): Promise<NormalizedImage> => {
  const facts = await decodeChatImage(output.data)
  if (
    facts.mediaType !== output.mediaType ||
    facts.width !== output.width ||
    facts.height !== output.height ||
    facts.animated ||
    facts.metadata ||
    facts.depth !== 'uchar' ||
    facts.space !== 'srgb' ||
    (alpha !== undefined && facts.hasAlpha !== alpha && !(alpha && output.mediaType === 'image/webp' && !facts.hasAlpha))
  )
    throw new ImageAttachmentError('ATTACHMENT_WRITE_FAILED', '图片处理结果校验失败，请重试。')
  return output
}

export const normalizeChatImage = async (data: Buffer, mediaType: ChatImageType, policy: ImagePolicy = imageNormalization): Promise<NormalizedImage> =>
  withImageProcessing(async () => {
    if (!data.length || data.length > imageAdmissionLimits.fileBytes) throw new ImageAttachmentError('IMAGE_TOO_LARGE', '单张图片最多 50 MiB，且不能为空。')
    const detected = await decodeChatImage(data, true)
    if (detected.mediaType !== mediaType) throw new ImageAttachmentError('IMAGE_TYPE_MISMATCH', '图片内容与声明的格式不一致。')
    if (
      detected.mediaType !== 'image/gif' &&
      !detected.animated &&
      !detected.metadata &&
      detected.depth === 'uchar' &&
      detected.space === 'srgb' &&
      data.length <= policy.maxBytes &&
      detected.width * detected.height <= policy.maxPixels &&
      Math.max(detected.width, detected.height) <= policy.maxDimension
    )
      return { data, mediaType, width: detected.width, height: detected.height }
    const sharp = await loadSharp()
    const size = imageDimensions(detected.width, detected.height, policy)
    try {
      const output = await encode(
        sharp(data, { failOn: 'error', limitInputPixels: false })
          .rotate()
          .toColourspace('srgb')
          .resize({ ...size, fit: 'inside', withoutEnlargement: true }),
        detected.hasAlpha,
        policy.maxBytes,
      )
      await verifyOutput(output, mediaType === 'image/gif' ? undefined : detected.hasAlpha)
      return {
        ...output,
        ...(output.width < detected.width || output.height < detected.height ? { originalDimensions: { width: detected.width, height: detected.height } } : {}),
      }
    } catch (error: unknown) {
      if (error instanceof ImageAttachmentError) throw error
      throw new ImageAttachmentError('ATTACHMENT_WRITE_FAILED', '图片规格化失败，请重新选择图片后重试。')
    }
  })

/** The request owner holds the shared processing slot across source reads and conversion. */
export const transformRequestImage = async (image: NormalizedImage, policy: ImagePolicy, verified?: DecodedImage): Promise<NormalizedImage> => {
  const detected = verified ?? (await decodeChatImage(image.data))
  const size = requestImageDimensions(image.width, image.height, policy)
  if (size.width === image.width && size.height === image.height && image.data.length <= policy.maxBytes) return image
  const sharp = await loadSharp()
  const pipeline = sharp(image.data, { failOn: 'error', limitInputPixels: false })
    .toColourspace('srgb')
    .resize({ ...(image.width >= image.height ? { width: size.width } : { height: size.height }), withoutEnlargement: true })
  const output = await verifyOutput(await encode(pipeline, detected.hasAlpha, policy.maxBytes), detected.hasAlpha)
  if (output.width * output.height > policy.maxPixels || Math.max(output.width, output.height) > policy.maxDimension || output.width > image.width || output.height > image.height)
    throw new ImageAttachmentError('ATTACHMENT_WRITE_FAILED', '请求图片尺寸不符合模型规格，请调整图片或模型规格后重试。')
  return output
}
