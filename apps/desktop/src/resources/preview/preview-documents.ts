import { randomUUID } from 'node:crypto'
import type { BrowserWindow } from 'electron'
import type { Static } from 'typebox'
import { previewLimits, previewRelativePath, type PrepareHtmlPreviewInput, type ResourceReadRequest, type ResourceScope } from '@workspace/shared'
import { resourceFileTarget, type ResourceResources } from '../workspace/resource-workspace.ts'
import { readWorkspaceBytes, decodeWorkspaceText, probeWorkspaceFile, workspaceVersion } from '../workspace/workspace-fs.ts'
import { FilePreviewError } from './file-preview-error.ts'

export const previewRequestKey = (input: ResourceScope & { requestId?: string }): string =>
  JSON.stringify([input.scopeId, input.generation, input.projectId, input.conversationId, input.taskId, input.requestId])
interface PreviewDocument {
  input: ResourceReadRequest
  version: string
  files: Map<string, { bytes: Buffer; mediaType: string }>
  interactive: boolean
}
export interface PreviewDocuments {
  pdf: (input: ResourceReadRequest, version: string, bytes: Buffer) => string
  html: (resources: ResourceResources, input: Static<typeof PrepareHtmlPreviewInput>, signal: AbortSignal) => string
  release: (key: string) => boolean
  close: () => void
}

/** A fresh origin per preview; its protocol serves only a complete, bounded package and has no file bridge. */
export const createPreviewDocuments = (window: BrowserWindow, authorize: (input: ResourceReadRequest, version: string) => Promise<void>): PreviewDocuments => {
  const documents = new Map<string, PreviewDocument>()
  const protocol = window.webContents.session.protocol
  protocol.handle('twilight-preview', async (request): Promise<Response> => {
    const url = new URL(request.url)
    const document = documents.get(url.hostname)
    if (!document) return new Response(null, { status: 404 })
    try {
      await authorize(document.input, document.version)
    } catch {
      documents.delete(url.hostname)
      return new Response('来源授权或版本已变化，请重新加载。', { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' } })
    }
    if (documents.get(url.hostname) !== document) return new Response(null, { status: 410 })
    const file = document.files.get(url.href)
    if (!file) return new Response(null, { status: 404 })
    const headers: Record<string, string> = { 'content-type': file.mediaType, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'access-control-allow-origin': '*' }
    if (file.mediaType.startsWith('text/html'))
      headers['content-security-policy'] =
        `default-src 'none'; script-src ${document.interactive ? `'unsafe-inline' twilight-preview://${url.hostname}` : "'none'"}; style-src 'unsafe-inline' twilight-preview://${url.hostname}; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`
    if (file.mediaType === 'application/pdf') {
      headers['accept-ranges'] = 'bytes'
      headers['content-disposition'] = 'inline'
      const range = request.headers.get('range')
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/u.exec(range)
        const start = match?.[1] ? Number(match[1]) : Math.max(0, file.bytes.length - Number(match?.[2]))
        const end = match?.[1] && match[2] ? Math.min(file.bytes.length - 1, Number(match[2])) : file.bytes.length - 1
        if (!match || !Number.isSafeInteger(start) || start > end || start >= file.bytes.length)
          return new Response(null, { status: 416, headers: { 'content-range': `bytes */${file.bytes.length}` } })
        headers['content-range'] = `bytes ${start}-${end}/${file.bytes.length}`
        return new Response(Uint8Array.from(file.bytes.subarray(start, end + 1)), { status: 206, headers })
      }
    }
    return new Response(Uint8Array.from(file.bytes), { headers })
  })
  const publish = (
    input: ResourceReadRequest,
    version: string,
    bytes: Buffer,
    mediaType: string,
    interactive = false,
    assets: { reference: string; bytes: Buffer; mediaType: string }[] = [],
  ): string => {
    if (documents.size >= 24) throw new FilePreviewError('临时预览数量已达上限，请关闭部分资源后重试。')
    const id = randomUUID()
    const url = `twilight-preview://${id}/document.${mediaType === 'application/pdf' ? 'pdf' : 'html'}`
    const files = new Map([[url, { bytes, mediaType }], ...assets.map((asset): [string, { bytes: Buffer; mediaType: string }] => [new URL(asset.reference, url).href, asset])])
    documents.set(id, { input, version, files, interactive })
    return url
  }
  return {
    pdf: (input, version, bytes) => publish(input, version, bytes, 'application/pdf'),
    html: (resources, input, signal) => {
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
      return publish(input, source.version, source.bytes, 'text/html; charset=utf-8', input.interactive, assets)
    },
    release: (key) => {
      let released = false
      documents.forEach((document, id): void => {
        if (previewRequestKey(document.input) === key) {
          documents.delete(id)
          released = true
        }
      })
      return released
    },
    close: (): void => {
      documents.clear()
      protocol.unhandle('twilight-preview')
    },
  }
}
