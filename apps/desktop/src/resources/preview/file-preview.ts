import { filePreviewFormats, previewExtensions, previewLimits, type ResourceContent, type ResourceReadRequest, type WorkspaceTarget } from '@workspace/shared/resources'
import { basename, extname } from 'node:path'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import type { WorkspaceFiles } from '../workspace/workspace-tools.ts'
import { decodeWorkspaceText, probeWorkspaceFile, readWorkspaceBytes, workspaceVersion } from '../workspace/workspace-fs.ts'
import { parseDelimitedPreview } from './delimited-preview.ts'
import { FilePreviewError } from './file-preview-error.ts'
import { assertPreviewPdf, type OfficePreviewRuntime } from './office-preview-runtime.ts'

export interface FilePreviewServices {
  runtime: OfficePreviewRuntime
  publishPdf: (bytes: Buffer, version: string) => string
}
interface PreviewRead {
  workspace: WorkspaceFiles
  projectId: string
  target: WorkspaceTarget
  input: ResourceReadRequest
  signal: AbortSignal
  services: FilePreviewServices
}
interface FilePreview {
  id: string
  accepts: (path: string) => boolean
  read: (read: PreviewRead) => Promise<ResourceContent>
}
const complete = ({ workspace, projectId, target, signal }: PreviewRead, limit: number = previewLimits.fileBytes): { bytes: Buffer; version: string; mode: number } => {
  signal.throwIfAborted()
  return readWorkspaceBytes(target, () => workspace.check(projectId, target), limit)
}
const pngSignature = '\x89PNG\r\n\x1a\n'
const checkSourceVersion = (read: PreviewRead, version: string): void => {
  read.workspace.check(read.projectId, read.target)
  const current = probeWorkspaceFile(read.target.path)
  if (!current || workspaceVersion(current) !== version) throw new FilePreviewError('源文件已变化，请重新加载预览。')
}
const imagePreview: FilePreview = {
  id: 'image',
  accepts: (path) => previewExtensions.image.test(path),
  read: async (read) => {
    const { bytes } = complete(read)
    const extension = extname(read.target.path).toLowerCase()
    const png = bytes.toString('latin1', 0, 8) === pngSignature
    const mediaType =
      extension === '.svg'
        ? 'image/svg+xml'
        : extension === '.webp'
          ? 'image/webp'
          : extension === '.gif'
            ? 'image/gif'
            : extension === '.png' || (!['.jpg', '.jpeg'].includes(extension) && png)
              ? 'image/png'
              : 'image/jpeg'
    const valid =
      mediaType === 'image/png'
        ? png
        : mediaType === 'image/jpeg'
          ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
          : mediaType === 'image/webp'
            ? bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP'
            : mediaType === 'image/gif'
              ? /^GIF8[79]a$/u.test(bytes.subarray(0, 6).toString())
              : /<svg(?:\s|>)/iu.test(decodeWorkspaceText(bytes, read.target.path))
    if (!valid) throw new FilePreviewError('图片内容与文件扩展名不符或已损坏。')
    return { kind: 'image', name: basename(read.target.path).slice(0, 160), mediaType, data: bytes.toString('base64') }
  },
}

const htmlPreview: FilePreview = {
  id: 'html',
  accepts: (path) => previewExtensions.html.test(path),
  read: async (read) => {
    const source = complete(read)
    return { kind: 'html', name: basename(read.target.path).slice(0, 160), path: read.target.path, version: source.version, source: decodeWorkspaceText(source.bytes, read.target.path) }
  },
}

const pdfPreview: FilePreview = {
  id: 'pdf',
  accepts: (path) => previewExtensions.pdf.test(path),
  read: async (read) => {
    const source = complete(read)
    assertPreviewPdf(source.bytes)
    return {
      kind: 'pdf',
      name: basename(read.target.path).slice(0, 160),
      path: read.target.path,
      version: source.version,
      url: read.services.publishPdf(source.bytes, source.version),
      missingFonts: [],
    }
  },
}

const officePreview: FilePreview = {
  id: 'office',
  accepts: (path) => previewExtensions.office.test(path),
  read: async (read) => {
    const source = complete(read, previewExtensions.spreadsheet.test(read.target.path) ? previewLimits.spreadsheetBytes : previewLimits.fileBytes)
    const check = (): void => {
      checkSourceVersion(read, source.version)
    }
    const result = await read.services.runtime.read(
      source,
      read.target.path,
      JSON.stringify([read.input.scopeId, read.input.generation, read.projectId, read.input.resource.kind === 'presented-file' ? read.input.resource.sessionId : read.input.conversationId]),
      check,
      read.signal,
    )
    check()
    read.signal.throwIfAborted()
    const info = { name: basename(read.target.path).slice(0, 160), path: read.target.path, version: source.version }
    return 'workbook' in result
      ? { kind: 'spreadsheet', ...info, workbook: result.workbook }
      : { kind: 'pdf', ...info, url: read.services.publishPdf(result.pdf, source.version), missingFonts: result.missingFonts }
  },
}

const delimitedPreview: FilePreview = {
  id: 'delimited',
  accepts: (path) => previewExtensions.delimited.test(path),
  read: async (read) => {
    const source = complete(read, previewLimits.spreadsheetBytes)
    const workbook = await parseDelimitedPreview(source.bytes, /\.tsv$/iu.test(read.target.path) ? '\t' : ',', read.signal)
    checkSourceVersion(read, source.version)
    return { kind: 'spreadsheet', name: basename(read.target.path).slice(0, 160), path: read.target.path, version: source.version, workbook }
  },
}

const unsupportedPreview: FilePreview = {
  id: 'unsupported',
  accepts: (path) => filePreviewFormats(path)[0] === 'auto',
  read: async (read) => unsupported(read),
}

const textPreview: FilePreview = {
  id: 'text',
  accepts: () => true,
  read: async (read) => {
    try {
      const format = read.input.format === 'auto' || !read.input.format ? filePreviewFormats(read.target.path)[0] : read.input.format
      return {
        kind: 'workspace-file',
        name: basename(read.target.path).slice(0, 160),
        ...(await read.workspace.read(read.projectId, read.target, read.input.offset || 1, read.signal)),
        ...(format === undefined ? {} : { format }),
      }
    } catch (error) {
      if (error instanceof ToolExecutionError && error.code === 'FS_NOT_TEXT') return unsupported(read)
      throw error
    }
  },
}
const previews: readonly FilePreview[] = [imagePreview, htmlPreview, pdfPreview, officePreview, delimitedPreview, unsupportedPreview, textPreview]
const unsupported = (read: PreviewRead): ResourceContent => {
  read.workspace.check(read.projectId, read.target)
  const file = probeWorkspaceFile(read.target.path)
  if (!file?.isFile()) throw new FilePreviewError('源文件已移动、删除或不是普通文件。')
  return {
    kind: 'unsupported',
    name: basename(read.target.path).slice(0, 160),
    path: read.target.path,
    fileType: extname(read.target.path).slice(1).toUpperCase() || '未知二进制',
    bytes: Number(file.size),
  }
}

/** Finite resource registrations retain the issued identity and ordinary workspace checks for every format. */
export const readFilePreview = async (
  workspace: WorkspaceFiles,
  projectId: string,
  target: WorkspaceTarget,
  input: ResourceReadRequest,
  signal: AbortSignal,
  services: FilePreviewServices,
  knownImage: boolean = false,
): Promise<ResourceContent> => {
  signal.throwIfAborted()
  if (input.format && input.format !== 'auto' && !filePreviewFormats(target.path).includes(input.format)) throw new FilePreviewError('此文件不支持所选预览格式。')
  const provider = input.format && ['text', 'code', 'markdown'].includes(input.format) ? textPreview : knownImage ? imagePreview : previews.find((preview) => preview.accepts(target.path))!
  const content = await provider.read({ workspace, projectId, target, input, signal, services })
  signal.throwIfAborted()
  return content
}
