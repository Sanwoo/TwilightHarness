import { type PrepareHtmlPreviewInput, type ResourceReadRequest, type ResourceScope, previewLimits, previewRelativePath } from '@workspace/shared/resources'
import type { Protocol } from 'electron'
import { randomUUID } from 'node:crypto'
import type { Static } from 'typebox'
import { resourceFileTarget, type ResourceResources } from '../resource-service.ts'
import { decodeWorkspaceText, probeWorkspaceFile, readWorkspaceBytes, workspaceVersion } from '../workspace/workspace-fs.ts'
import { FilePreviewError } from './file-preview-error.ts'

export const previewRequestKey = (input: ResourceScope & { requestId?: string }): string =>
  JSON.stringify([input.scopeId, input.generation, input.projectId, input.conversationId, input.taskId, input.requestId])
interface PreviewDocument {
  input: ResourceReadRequest
  version: string
  documentUrl: string
  files: Map<string, { bytes: Buffer; mediaType: string }>
  interactive: boolean
  /** HTML documents belong to one preview window and release on close; PDF documents belong to the resource read lifecycle. */
  windowOwned: boolean
}
interface PreviewDocumentsContext {
  documents: Map<string, PreviewDocument>
  authorize: (input: ResourceReadRequest, version: string) => Promise<void>
  onRelease: ((url: string) => void) | undefined
}
export interface PreviewDocuments {
  pdf: (input: ResourceReadRequest, version: string, bytes: Buffer) => string
  html: (resources: ResourceResources, input: Static<typeof PrepareHtmlPreviewInput>, signal: AbortSignal) => string
  has: (url: string) => boolean
  authorize: (url: string) => Promise<void>
  release: (key: string) => boolean
  releaseUrl: (url: string, windowOnly?: boolean) => boolean
  clear: () => void
  close: () => void
}

/** Resolve only the exact document URL issued by publish, never an asset URL under the same origin. */
const findPreviewDocument = (documents: Map<string, PreviewDocument>, url: string): { id: string; document: PreviewDocument } | undefined => {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'twilight-preview:') return undefined
    const document = documents.get(parsed.hostname)
    return document?.documentUrl === parsed.href ? { id: parsed.hostname, document } : undefined
  } catch {
    return undefined
  }
}

const previewFileHeaders = (document: PreviewDocument, file: { bytes: Buffer; mediaType: string }, url: URL): Record<string, string> => {
  const headers: Record<string, string> = { 'content-type': file.mediaType, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'access-control-allow-origin': '*' }
  if (file.mediaType.startsWith('text/html'))
    headers['content-security-policy'] =
      `default-src 'none'; script-src ${document.interactive ? `'unsafe-inline' twilight-preview://${url.hostname}` : "'none'"}; style-src 'unsafe-inline' twilight-preview://${url.hostname}; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`
  return headers
}

const previewRangeResponse = (file: { bytes: Buffer; mediaType: string }, request: Request, headers: Record<string, string>): Response | undefined => {
  if (file.mediaType !== 'application/pdf') return undefined
  headers['accept-ranges'] = 'bytes'
  headers['content-disposition'] = 'inline'
  const range = request.headers.get('range')
  if (!range) return undefined
  const match = /^bytes=(\d*)-(\d*)$/u.exec(range)
  const start = match?.[1] ? Number(match[1]) : Math.max(0, file.bytes.length - Number(match?.[2]))
  const end = match?.[1] && match[2] ? Math.min(file.bytes.length - 1, Number(match[2])) : file.bytes.length - 1
  if (!match || !Number.isSafeInteger(start) || start > end || start >= file.bytes.length) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${file.bytes.length}` } })
  headers['content-range'] = `bytes ${start}-${end}/${file.bytes.length}`
  return new Response(Uint8Array.from(file.bytes.subarray(start, end + 1)), { status: 206, headers })
}

const handlePreviewRequest = async (context: PreviewDocumentsContext, request: Request): Promise<Response> => {
  const url = new URL(request.url)
  const document = context.documents.get(url.hostname)
  if (!document) return new Response(null, { status: 404 })
  try {
    await context.authorize(document.input, document.version)
  } catch {
    context.documents.delete(url.hostname)
    context.onRelease?.(document.documentUrl)
    return new Response('来源授权或版本已变化，请重新加载。', { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' } })
  }
  if (context.documents.get(url.hostname) !== document) return new Response(null, { status: 410 })
  const file = document.files.get(url.href)
  if (!file) return new Response(null, { status: 404 })
  const headers = previewFileHeaders(document, file, url)
  return previewRangeResponse(file, request, headers) ?? new Response(Uint8Array.from(file.bytes), { headers })
}

const publishPreviewDocument = (
  documents: Map<string, PreviewDocument>,
  input: ResourceReadRequest,
  version: string,
  bytes: Buffer,
  mediaType: string,
  options: {
    interactive?: boolean
    assets?: { reference: string; bytes: Buffer; mediaType: string }[]
    windowOwned?: boolean
  } = {},
): string => {
  if (documents.size >= 24) throw new FilePreviewError('临时预览数量已达上限，请关闭部分资源后重试。')
  const id = randomUUID()
  const url = `twilight-preview://${id}/document.${mediaType === 'application/pdf' ? 'pdf' : 'html'}`
  const files = new Map([[url, { bytes, mediaType }], ...(options.assets ?? []).map((asset): [string, { bytes: Buffer; mediaType: string }] => [new URL(asset.reference, url).href, asset])])
  documents.set(id, { input, version, documentUrl: url, files, interactive: options.interactive === true, windowOwned: options.windowOwned === true })
  return url
}

const createHtmlPreview = (context: PreviewDocumentsContext, resources: ResourceResources, input: Static<typeof PrepareHtmlPreviewInput>, signal: AbortSignal): string => {
  signal.throwIfAborted()
  const target = resourceFileTarget(resources, input, input.resource)
  if (!/\.html?$/iu.test(target.path)) throw new FilePreviewError('仅 HTML 文件可以创建交互预览。')
  const source = readWorkspaceBytes(target, () => resources.workspace!.check(input.projectId, target), previewLimits.fileBytes)
  if (source.version !== input.version) throw new FilePreviewError('源文件已变化，请重新加载预览。')
  let total = source.bytes.length
  const assets = [...new Map(input.assets.map((asset) => [`${asset.kind}:${asset.reference}`, asset])).values()].map((asset) => {
    signal.throwIfAborted()
    const path = previewRelativePath(asset.reference)
    if (!path || !(asset.kind === 'script' ? /\.js$/iu : /\.css$/iu).test(path) || (asset.kind === 'script' && !input.interactive))
      throw new FilePreviewError('HTML 仅允许打包直接声明的相对 JS/CSS 资源。')
    const related = resources.workspace!.related(input.projectId, target, path)
    const file = readWorkspaceBytes(related, () => resources.workspace!.check(input.projectId, related), previewLimits.assetBytes)
    total += file.bytes.length
    if (total > previewLimits.fileBytes) throw new FilePreviewError('HTML 与资产合计超过 32 MiB 预览上限，可切换查看源码。')
    decodeWorkspaceText(file.bytes, related.path)
    return { reference: asset.reference, bytes: file.bytes, mediaType: asset.kind === 'script' ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8' }
  })
  resources.workspace!.check(input.projectId, target)
  const current = probeWorkspaceFile(target.path)
  if (!current || workspaceVersion(current) !== source.version) throw new FilePreviewError('源文件已变化，请重新加载预览。')
  signal.throwIfAborted()
  return publishPreviewDocument(context.documents, input, source.version, source.bytes, 'text/html; charset=utf-8', { interactive: input.interactive, assets, windowOwned: true })
}

const authorizePreviewDocument = async (context: PreviewDocumentsContext, url: string): Promise<void> => {
  const found = findPreviewDocument(context.documents, url)
  if (!found) throw new FilePreviewError('预览文档已失效或不属于当前授权范围，请重新加载。')
  try {
    await context.authorize(found.document.input, found.document.version)
  } catch (error: unknown) {
    if (context.documents.get(found.id) === found.document) {
      context.documents.delete(found.id)
      context.onRelease?.(found.document.documentUrl)
    }
    throw error
  }
  if (context.documents.get(found.id) !== found.document) throw new FilePreviewError('预览文档已失效或不属于当前授权范围，请重新加载。')
}

const releasePreviewDocuments = (context: PreviewDocumentsContext, key: string): boolean => {
  let released = false
  context.documents.forEach((document, id): void => {
    if (previewRequestKey(document.input) === key) {
      context.documents.delete(id)
      context.onRelease?.(document.documentUrl)
      released = true
    }
  })
  return released
}

const releasePreviewUrl = (context: PreviewDocumentsContext, url: string, windowOnly: boolean): boolean => {
  const found = findPreviewDocument(context.documents, url)
  if (!found || (windowOnly && !found.document.windowOwned)) return false
  context.documents.delete(found.id)
  context.onRelease?.(found.document.documentUrl)
  return true
}

const clearPreviewDocuments = (context: PreviewDocumentsContext): void => {
  const urls = [...context.documents.values()].map((document) => document.documentUrl)
  context.documents.clear()
  urls.forEach((url) => context.onRelease?.(url))
}

const closePreviewDocuments = (context: PreviewDocumentsContext, protocol: Pick<Protocol, 'handle' | 'unhandle'>): void => {
  clearPreviewDocuments(context)
  protocol.unhandle('twilight-preview')
}

/** A fresh origin per preview; its protocol serves only a complete, bounded package and has no file bridge. */
export const createPreviewDocuments = (
  protocol: Pick<Protocol, 'handle' | 'unhandle'>,
  authorize: (input: ResourceReadRequest, version: string) => Promise<void>,
  onRelease?: (url: string) => void,
): PreviewDocuments => {
  const documents = new Map<string, PreviewDocument>()
  const context: PreviewDocumentsContext = { documents, authorize, onRelease: onRelease ?? undefined }
  protocol.handle('twilight-preview', (request) => handlePreviewRequest(context, request))
  return {
    pdf: (input, version, bytes) => publishPreviewDocument(documents, input, version, bytes, 'application/pdf'),
    html: (resources, input, signal) => createHtmlPreview(context, resources, input, signal),
    /** Only main-resolved document URLs issued by this reader may open a dedicated no-bridge window. */
    has: (url) => !!findPreviewDocument(documents, url),
    authorize: (url) => authorizePreviewDocument(context, url),
    release: (key) => releasePreviewDocuments(context, key),
    releaseUrl: (url, windowOnly = false) => releasePreviewUrl(context, url, windowOnly),
    clear: (): void => clearPreviewDocuments(context),
    close: (): void => closePreviewDocuments(context, protocol),
  }
}
