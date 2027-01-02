/**
 * Module: resources/attachments/attachment-operations-api
 * Responsibility: bind profile-owned attachment read, write and import operations with current authority checks.
 * Boundary: storage-backed attachment operations; paths and grants remain owned by profile artifacts and projects.
 */
import { type BlobRef, BlobRefSchema, parseDto } from '@workspace/shared/common'
import type { ChatFile } from '@workspace/shared/sessions'
import type { ImageAttachmentRef } from '@workspace/shared/capabilities'
import type { LocalCommitInput, LocalScopeInput, LocalSnapshot } from '@workspace/shared/shell'
import { imageAdmissionLimits, imageMediaTypeForName } from '@workspace/shared/resources'
import { basename, join } from 'node:path'
import type { WorkspaceResources } from '../../kernel/contracts/profile.ts'
import { referenceAllowed } from '../../execution/control/task-validation.ts'
import { chatFile } from '../../sessions/chat-service.ts'
import type { DurableStore } from '../../storage/durable-store.ts'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'
import { deleteBlob, importSelectedFile, readBlob, readSelectedFile, writeBlob } from '../../storage/local-files.ts'
import { type ProjectsState, type ProjectState } from '../../storage/profile-storage-schema.ts'
import { validateChatImage } from './chat-image.ts'
import type { ImageAttachments } from './image-attachments.ts'

/** Attachment operations implemented from profile storage and project authority hooks. */
export type AttachmentOperations = Pick<
  WorkspaceResources,
  | 'readImageAttachment'
  | 'readImageSourceBytes'
  | 'readImageSourceLabel'
  | 'requestImageAttachment'
  | 'imageExecutionPath'
  | 'importChatImages'
  | 'readChatImage'
  | 'importChatPaths'
  | 'readBrowserUpload'
  | 'readArtifact'
  | 'readText'
  | 'writeArtifact'
  | 'removeArtifact'
>

/** Dependencies for binding profile-owned attachment operations. */
export interface AttachmentOperationsContext {
  scope: LocalScopeInput
  artifacts: string
  guard: (input: LocalScopeInput) => void
  readProject: (id: string) => ProjectState
  project: (state: ProjectsState, id: string) => ProjectState
  change: (input: LocalCommitInput, update: (state: ProjectsState) => void) => Promise<LocalSnapshot>
  images: ImageAttachments
  imagePaths: Map<string, ImageAttachmentRef>
  authorizeImage: (projectId: string, ref: ImageAttachmentRef) => void
  projects: Pick<DurableStore<ProjectsState>, 'revision'>
  freeze: () => void
  owner: () => Pick<WorkspaceResources, 'importChatImages'>
}

const createImageAttachmentOperations = (
  context: AttachmentOperationsContext,
): Pick<AttachmentOperations, 'readImageAttachment' | 'readImageSourceBytes' | 'readImageSourceLabel' | 'requestImageAttachment' | 'imageExecutionPath'> => ({
  readImageAttachment: (projectId, ref) => {
    context.authorizeImage(projectId, ref)
    const { path, ...image } = context.images.resolve(ref)
    context.imagePaths.set(`${projectId}/${path}`, ref)
    context.imagePaths.set(`${projectId}/attachment://${ref.hash}`, ref)
    return image
  },
  readImageSourceBytes: (projectId, ref, source) => {
    context.authorizeImage(projectId, ref)
    return context.images.sourceBytes(ref, source)
  },
  readImageSourceLabel: (projectId, ref, source) => {
    context.authorizeImage(projectId, ref)
    return context.images.sourceName(ref, source)
  },
  requestImageAttachment: async (projectId, ref, route, signal) => {
    context.authorizeImage(projectId, ref)
    const output = await context.images.request(ref, route, signal)
    context.authorizeImage(projectId, ref)
    return output
  },
  imageExecutionPath: (projectId, ref) => {
    context.authorizeImage(projectId, ref)
    const path = context.images.hostPath(ref)
    context.imagePaths.set(`${projectId}/${path}`, ref)
    context.imagePaths.set(`${projectId}/attachment://${ref.hash}`, ref)
    return path
  },
})

const createChatImageOperations = (context: AttachmentOperationsContext): Pick<AttachmentOperations, 'importChatImages' | 'readChatImage'> => ({
  importChatImages: async (input, uploads) => {
    context.guard(input)
    if (!context.readProject(input.projectId).permissions.fileAccess) throw new LocalOperationError('请先授权项目读取输入。')
    const refs = await context.images.save(input.projectId, uploads)
    context.guard(input)
    if (!context.readProject(input.projectId).permissions.fileAccess) throw new LocalOperationError('项目文件授权已改变。')
    return refs.map(({ image, source, name }) => ({
      kind: 'file',
      id: image.fileId,
      label: name,
      version: image.version,
      hash: image.hash,
      bytes: image.bytes,
      mediaType: image.mediaType,
      image,
      imageSource: source,
    }))
  },
  /** Read only a verified authorized image snapshot; binary bytes never enter text tools. */
  readChatImage: (projectId, id) => {
    context.guard(context.scope)
    const row = context.readProject(projectId)
    const file = row.files.find((file): boolean => file.id === id)
    if (!file?.mediaType || !referenceAllowed(row, file.blob)) throw new Error('图片已撤权或不可用。')
    const bytes = readBlob(join(context.artifacts, projectId), file.blob)
    const size = validateChatImage(bytes, file.mediaType)
    return { data: bytes.toString('base64'), mediaType: file.mediaType, ...size }
  },
})

const createChatPathOperations = (context: AttachmentOperationsContext): Pick<AttachmentOperations, 'importChatPaths'> => ({
  /** Import a native selection without adding or changing any grant or permission. */
  importChatPaths: async (input, paths) => {
    context.guard(input)
    const row = context.readProject(input.projectId)
    const revision = context.projects.revision()
    if (!row.permissions.fileAccess) throw new LocalOperationError('请先授权项目文件读取。')
    let sourceBytes = 0
    const sources = paths.map((path) => {
      const mediaType = imageMediaTypeForName(path)
      if (!mediaType) return { path }
      const source = readSelectedFile(path, row.grants, imageAdmissionLimits.fileBytes)
      sourceBytes += source.bytes.length
      if (sourceBytes > imageAdmissionLimits.messageBytes) throw new LocalOperationError('MESSAGE_IMAGES_TOO_LARGE: 图片源文件合计最多 200 MiB。')
      return { path, mediaType, ...source }
    })
    const uploads = sources.flatMap((source) =>
      'mediaType' in source
        ? [
            {
              data: source.bytes,
              mediaType: source.mediaType,
              name: basename(source.path)
                .replace(/[\p{Cc}/\\]/gu, '_')
                .slice(0, 160),
            },
          ]
        : [],
    )
    const prepared = await context.owner().importChatImages(input, uploads)
    context.guard(input)
    const current = context.readProject(input.projectId)
    if (!current.permissions.fileAccess) throw new LocalOperationError('项目文件授权已改变。')
    if (context.projects.revision() !== revision) throw new LocalOperationError('项目状态已改变，请重新添加附件。')
    const files = [...current.files]
    let imageIndex = 0
    const result = sources.map((source): ChatFile => {
      if ('mediaType' in source) return prepared[imageIndex++]!
      const file = importSelectedFile(source.path, current.grants, join(context.artifacts, current.id), files)
      if (!files.some((item) => item.id === file.id)) files.push(file)
      return chatFile(file)
    })
    if (files.length !== current.files.length)
      await context.change({ ...input, expectedRevision: revision }, (state): void => {
        const row = context.project(state, input.projectId)
        if (!row.permissions.fileAccess) throw new LocalOperationError('项目文件授权已改变。')
        row.files = files
      })
    return result
  },
})

const createArtifactOperations = (context: AttachmentOperationsContext): Pick<AttachmentOperations, 'readBrowserUpload' | 'readArtifact' | 'readText' | 'writeArtifact' | 'removeArtifact'> => ({
  /** Read one immutable input identity; callers also enforce the Session's admitted input set. */
  readBrowserUpload: (projectId, fileId) => {
    context.guard(context.scope)
    const row = context.readProject(projectId)
    const file = row.files.find((file) => file.id === fileId)
    if (!file || !referenceAllowed(row, file.blob)) throw new Error('Upload file authority unavailable')
    return { name: file.name, bytes: readBlob(join(context.artifacts, projectId), file.blob) }
  },
  /** Read an owned immutable artifact only through trusted main capabilities. */
  readArtifact: (projectId: string, ref: BlobRef): string => {
    context.guard(context.scope)
    const row = context.readProject(projectId)
    if (!referenceAllowed(row, ref)) throw new Error('File authorization revoked')
    return readBlob(join(context.artifacts, projectId), ref).toString('utf8')
  },
  /** Resolve an imported text ID and recheck current project and directory grants. */
  readText: (projectId: string, fileId: string): string => {
    context.guard(context.scope)
    const row = context.readProject(projectId)
    const file = row.files.find((entry): boolean => entry.id === fileId)
    if (!file || file.mediaType || !referenceAllowed(row, file.blob)) throw new Error('Authorized text not found')
    return readBlob(join(context.artifacts, projectId), file.blob).toString('utf8')
  },
  /** Trusted Runtime artifacts use generated IDs and the same write-before-reference protocol. */
  writeArtifact: (input: LocalScopeInput & { projectId: string }, bytes: Buffer): BlobRef => {
    context.guard(input)
    context.readProject(input.projectId)
    try {
      return parseDto(BlobRefSchema, writeBlob(join(context.artifacts, input.projectId), bytes))
    } catch (error: unknown) {
      context.freeze()
      throw error
    }
  },
  /** Remove one unreferenced artifact by opaque id; paths stay confined to its project namespace. */
  removeArtifact: (projectId: string, id: string): boolean => {
    context.guard(context.scope)
    const row = context.readProject(projectId)
    return deleteBlob(join(context.artifacts, row.id), id)
  },
})

/** Bind profile-owned attachments while checking current authority at each operation. */
export const createAttachmentOperationsApi = (context: AttachmentOperationsContext): AttachmentOperations => ({
  ...createImageAttachmentOperations(context),
  ...createChatImageOperations(context),
  ...createChatPathOperations(context),
  ...createArtifactOperations(context),
})
