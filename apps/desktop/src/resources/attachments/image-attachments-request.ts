/**
 * Module: resources/attachments/image-attachments-request
 * Responsibility: cache, transform and share request-specific image projections within bounded processing.
 * Boundary: immutable attachment reads plus disposable request caches owned by one profile.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, renameSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { Type, type Static } from 'typebox'
import { type ImageAttachmentRef, type ModelRoute, ImageAttachmentRefSchema } from '@workspace/shared/capabilities'
import { type ImagePolicy, imageNormalization, requestImageDimensions } from '@workspace/shared/resources'
import { canonicalJson, parseDto, waitWithAbort } from '@workspace/shared/common'
import { readBounded } from '../../storage/local-files.ts'
import { ImageAttachmentError, decodeChatImage, imageEngineVersion, probeChatImage, transformRequestImage, withImageProcessing, type NormalizedImage } from './chat-image.ts'
import { digest, prepareDirectory, readAttachmentObject, writeComplete } from './image-attachments-core.ts'

interface RequestOperation {
  promise: Promise<NormalizedImage>
  waiters: number
  abort: AbortController
}
/** In-flight request projection operations keyed by route/policy/attachment identity. */
export type ImageAttachmentInflight = Map<string, RequestOperation>
type ProbeFacts = Awaited<ReturnType<typeof decodeChatImage>>
const CacheRecordSchema = Type.Pick(ImageAttachmentRefSchema, ['hash', 'bytes', 'mediaType', 'width', 'height'])

const requestImagePolicy = (route: ModelRoute): ImagePolicy =>
  route.imagePolicy ?? (route.api === 'anthropic-messages' ? { maxPixels: 1_150_000, maxDimension: 1568, maxBytes: 4 * 1024 * 1024 } : imageNormalization)

const computeRequestImageKey = async (ref: ImageAttachmentRef, route: ModelRoute, policy: ImagePolicy, target: { width: number; height: number }): Promise<string> =>
  digest(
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

const matchesCachedMetadata = (record: Static<typeof CacheRecordSchema>, data: Buffer, facts: ProbeFacts): boolean =>
  digest(data) === record.hash && data.length === record.bytes && facts.mediaType === record.mediaType && facts.width === record.width && facts.height === record.height

const matchesRequestedFacts = (facts: ProbeFacts, policy: ImagePolicy, target: { width: number; height: number }, sourceFacts: ProbeFacts): boolean =>
  facts.width <= target.width &&
  facts.height <= target.height &&
  facts.width * facts.height <= policy.maxPixels &&
  Math.max(facts.width, facts.height) <= policy.maxDimension &&
  !facts.animated &&
  !facts.metadata &&
  facts.depth === 'uchar' &&
  facts.space === 'srgb' &&
  (facts.hasAlpha === sourceFacts.hasAlpha || (sourceFacts.hasAlpha && !facts.hasAlpha && facts.mediaType === 'image/webp'))

const loadCachedRequestImage = async (
  directory: string,
  key: string,
  policy: ImagePolicy,
  target: { width: number; height: number },
  sourceFacts: ProbeFacts,
): Promise<NormalizedImage | undefined> => {
  try {
    const record = parseDto(CacheRecordSchema, JSON.parse(readBounded(directory, `${key}.json`, 1024).toString()) as unknown)
    // The quality target is soft; the recorded size and digest verify an exhausted ladder too.
    const data = readBounded(directory, key, record.bytes)
    const facts = await probeChatImage(data)
    if (matchesCachedMetadata(record, data, facts) && matchesRequestedFacts(facts, policy, target, sourceFacts)) return { data, mediaType: facts.mediaType, width: facts.width, height: facts.height }
  } catch {
    /* Cache entries are disposable; a miss or integrity failure regenerates them. */
  }
  return undefined
}

const writeRequestImageCache = (directory: string, path: string, output: NormalizedImage): void => {
  prepareDirectory(directory)
  const temporary = `${path}.${randomUUID()}.partial`
  const metadata = `${temporary}.json`
  try {
    writeComplete(temporary, output.data, false)
    writeComplete(metadata, Buffer.from(JSON.stringify({ hash: digest(output.data), bytes: output.data.length, mediaType: output.mediaType, width: output.width, height: output.height })), false)
    renameSync(temporary, path)
    renameSync(metadata, `${path}.json`)
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary)
    if (existsSync(metadata)) unlinkSync(metadata)
  }
}

const computeRequestedImage = async (
  root: string,
  cache: string,
  key: string,
  ref: ImageAttachmentRef,
  policy: ImagePolicy,
  target: { width: number; height: number },
  abort: AbortController,
): Promise<NormalizedImage> => {
  abort.signal.throwIfAborted()
  const source = readAttachmentObject(root, ref)
  const directory = join(cache, 'request-images', key.slice(0, 2))
  const path = join(directory, key)
  const sourceFacts = await decodeChatImage(source.data)
  if (target.width === source.width && target.height === source.height && source.data.length <= policy.maxBytes) return source
  const cached = await loadCachedRequestImage(directory, key, policy, target, sourceFacts)
  if (cached) return cached
  const output = await transformRequestImage(source, policy, sourceFacts)
  writeRequestImageCache(directory, path, output)
  return output
}

const startRequestOperation = (root: string, cache: string, key: string, ref: ImageAttachmentRef, policy: ImagePolicy, target: { width: number; height: number }): RequestOperation => {
  const abort = new AbortController()
  const promise = Promise.resolve().then(() => withImageProcessing((): Promise<NormalizedImage> => computeRequestedImage(root, cache, key, ref, policy, target, abort)))
  return { promise, waiters: 0, abort }
}

/** Resolve and share one request-specific image projection across waiters until the last leaves. */
export const requestImageAttachment = async (
  root: string,
  cache: string,
  inflight: ImageAttachmentInflight,
  ref: ImageAttachmentRef,
  route: ModelRoute,
  signal?: AbortSignal,
): Promise<NormalizedImage> => {
  signal?.throwIfAborted()
  if (!route.input.includes('image')) throw new ImageAttachmentError('MODEL_IMAGE_UNSUPPORTED', '当前模型不支持图片，请选择支持图片的模型。')
  // Routes can declare exact budgets; defaults also bound Anthropic's smaller raster tier.
  const policy = requestImagePolicy(route)
  const target = requestImageDimensions(ref.width, ref.height, policy)
  const key = await computeRequestImageKey(ref, route, policy, target)
  signal?.throwIfAborted()
  const identity = canonicalJson([key, ref])
  let operation = inflight.get(identity)
  if (!operation) {
    operation = startRequestOperation(root, cache, key, ref, policy, target)
    inflight.set(identity, operation)
    void operation.promise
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
}
