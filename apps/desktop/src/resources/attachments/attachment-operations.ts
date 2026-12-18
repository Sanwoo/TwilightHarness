import type { BlobRef, ChatFile, ImageAttachmentRef, LocalCommitInput, LocalScopeInput, LocalSnapshot } from '@workspace/shared'
import { BlobRefSchema, parseDto } from '@workspace/shared/common'
import { imageAdmissionLimits, imageMediaTypeForName } from '@workspace/shared/resources'
import { basename, join } from 'node:path'
import type { ProfileResources } from '../../app/profile-resources.ts'
import { referenceAllowed } from '../../execution/control/task-validation.ts'
import { chatFile } from '../../sessions/chat-service.ts'
import type { DurableStore } from '../../storage/durable-store.ts'
import { LocalOperationError } from '../../storage/local-error.ts'
import { importSelectedFile, readBlob, readSelectedFile, writeBlob } from '../../storage/local-files.ts'
import { type ProjectsState, type ProjectState } from '../../storage/profile-storage-schema.ts'
import { validateChatImage } from './chat-image.ts'
import type { ImageAttachments } from './image-attachments.ts'
/** Bind profile-owned attachments while checking current authority at each operation. */
export const createAttachmentOperations = ({
  scope,
  artifacts,
  guard,
  readProject,
  project,
  change,
  images,
  imagePaths,
  authorizeImage,
  projects,
  freeze,
  owner,
}: {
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
  owner: () => ProfileResources
}): Pick<
  ProfileResources,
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
> => ({
  readImageAttachment: (projectId, ref) => {
    authorizeImage(projectId, ref)
    const { path, ...image } = images.resolve(ref)
    imagePaths.set(`${projectId}/${path}`, ref)
    imagePaths.set(`${projectId}/attachment://${ref.hash}`, ref)
    return image
  },
  readImageSourceBytes: (projectId, ref, source) => {
    authorizeImage(projectId, ref)
    return images.sourceBytes(ref, source)
  },
  readImageSourceLabel: (projectId, ref, source) => {
    authorizeImage(projectId, ref)
    return images.sourceName(ref, source)
  },
  requestImageAttachment: async (projectId, ref, route, signal) => {
    authorizeImage(projectId, ref)
    const output = await images.request(ref, route, signal)
    authorizeImage(projectId, ref)
    return output
  },
  imageExecutionPath: (projectId, ref) => {
    authorizeImage(projectId, ref)
    const path = images.hostPath(ref)
    imagePaths.set(`${projectId}/${path}`, ref)
    imagePaths.set(`${projectId}/attachment://${ref.hash}`, ref)
    return path
  },
  importChatImages: async (input, uploads) => {
    guard(input)
    if (!readProject(input.projectId).permissions.fileAccess) throw new LocalOperationError('请先授权项目读取输入。')
    const refs = await images.save(input.projectId, uploads)
    guard(input)
    if (!readProject(input.projectId).permissions.fileAccess) throw new LocalOperationError('项目文件授权已改变。')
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
    guard(scope)
    const row = readProject(projectId)
    const file = row.files.find((file): boolean => file.id === id)
    if (!file?.mediaType || !referenceAllowed(row, file.blob)) throw new Error('图片已撤权或不可用。')
    const bytes = readBlob(join(artifacts, projectId), file.blob)
    const size = validateChatImage(bytes, file.mediaType)
    return { data: bytes.toString('base64'), mediaType: file.mediaType, ...size }
  },
  /** Import a native selection without adding or changing any grant or permission. */
  importChatPaths: async (input, paths) => {
    guard(input)
    const row = readProject(input.projectId)
    const revision = projects.revision()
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
    const prepared = await owner().importChatImages(input, uploads)
    guard(input)
    const current = readProject(input.projectId)
    if (!current.permissions.fileAccess) throw new LocalOperationError('项目文件授权已改变。')
    if (projects.revision() !== revision) throw new LocalOperationError('项目状态已改变，请重新添加附件。')
    const files = [...current.files]
    let imageIndex = 0
    const result = sources.map((source): ChatFile => {
      if ('mediaType' in source) return prepared[imageIndex++]!
      const file = importSelectedFile(source.path, current.grants, join(artifacts, current.id), files)
      if (!files.some((item) => item.id === file.id)) files.push(file)
      return chatFile(file)
    })
    if (files.length !== current.files.length)
      await change({ ...input, expectedRevision: revision }, (state): void => {
        const row = project(state, input.projectId)
        if (!row.permissions.fileAccess) throw new LocalOperationError('项目文件授权已改变。')
        row.files = files
      })
    return result
  },
  /** Read one immutable input identity; callers also enforce the Session's admitted input set. */
  readBrowserUpload: (projectId, fileId) => {
    guard(scope)
    const row = readProject(projectId)
    const file = row.files.find((file) => file.id === fileId)
    if (!file || !referenceAllowed(row, file.blob)) throw new Error('Upload file authority unavailable')
    return { name: file.name, bytes: readBlob(join(artifacts, projectId), file.blob) }
  },
  /** Read an owned immutable artifact only through trusted main capabilities. */
  readArtifact: (projectId: string, ref: BlobRef): string => {
    guard(scope)
    const row = readProject(projectId)
    if (!referenceAllowed(row, ref)) throw new Error('File authorization revoked')
    return readBlob(join(artifacts, projectId), ref).toString('utf8')
  },
  /** Resolve an imported text ID and recheck current project and directory grants. */
  readText: (projectId: string, fileId: string): string => {
    guard(scope)
    const row = readProject(projectId)
    const file = row.files.find((entry): boolean => entry.id === fileId)
    if (!file || file.mediaType || !referenceAllowed(row, file.blob)) throw new Error('Authorized text not found')
    return readBlob(join(artifacts, projectId), file.blob).toString('utf8')
  },
  /** Trusted Runtime artifacts use generated IDs and the same write-before-reference protocol. */
  writeArtifact: (input: LocalScopeInput & { projectId: string }, bytes: Buffer): BlobRef => {
    guard(input)
    readProject(input.projectId)
    try {
      return parseDto(BlobRefSchema, writeBlob(join(artifacts, input.projectId), bytes))
    } catch (error: unknown) {
      freeze()
      throw error
    }
  },
})
