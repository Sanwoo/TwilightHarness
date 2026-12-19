import { type ImageAttachmentRef, type ModelRoute, type ToolContent, ImageAttachmentRefSchema, ToolFileRefSchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import type { ProfileScopeResources, WorkspaceResources } from '../../kernel/contracts/profile.ts'
import type { PiResources } from '../agent/pi-resources.ts'
import type { PiReply } from '../runtime/runtime-protocol.ts'
import { storedImageContent } from '../../resources/attachments/request-images.ts'
import type { ToolContext } from './tool-registry.ts'

type Resources = Pick<PiResources, 'projectSnapshot' | 'readImageAttachment' | 'readText'>

type FileRef = import('typebox').Static<typeof ToolFileRefSchema>
type Attachment = ImageAttachmentRef | FileRef

/** Host-issued private handles are call-scoped; complete refs are reauthorized by identity, never session history. */
export const createToolResources = (
  resources: Resources,
  projectId: string,
  authorize: () => boolean,
): {
  issue: (scope: symbol, ref: Attachment) => { kind: 'handle'; id: string }
  release: (scope: symbol) => void
  materialize: (scope: symbol, content: ToolContent) => { content: ToolContent; modelContent: NonNullable<PiReply['modelContent']> }
} => {
  const handles = new Map<string, { scope: symbol; ref: Attachment }>()
  return {
    issue: (scope, ref) => {
      const id = randomUUID()
      handles.set(id, { scope, ref: structuredClone(ref) })
      return { kind: 'handle', id }
    },
    release: (scope): void => {
      for (const [id, entry] of handles) if (entry.scope === scope) handles.delete(id)
    },
    materialize: (scope, content) => {
      const modelContent: NonNullable<PiReply['modelContent']> = []
      const resolved: ToolContent = content.map((part) => {
        if (part.type === 'text') {
          modelContent.push(part)
          return part
        }
        const handle = part.ref.kind === 'handle' ? handles.get(part.ref.id) : undefined
        if (part.ref.kind === 'handle' && (!handle || handle.scope !== scope)) throw new Error('Private tool handle is outside this call scope')
        const ref = handle?.ref ?? part.ref
        if (ref.kind === 'handle' || ref.kind !== part.type || ref.projectId !== projectId || !authorize()) throw new Error('Tool resource authority unavailable')
        const project = resources.projectSnapshot(projectId)
        if (!project?.permissions.fileAccess) throw new Error('Tool resource permission changed')
        if (part.type === 'image' && ref.kind === 'image') {
          parseDto(ImageAttachmentRefSchema, ref)
          if (!resources.readImageAttachment) throw new Error('Image attachment service unavailable')
          resources.readImageAttachment(projectId, ref)
          modelContent.push(storedImageContent(ref))
          return { type: 'image', ref }
        }
        const file = project.files.find((file) => file.id === ref.fileId && file.version === ref.version && file.hash === ref.hash && file.bytes === ref.bytes && file.readable)
        if (!file || !project.grants.some((grant) => grant.id === file.grantId && grant.active)) throw new Error('Tool resource identity or permission changed')
        if (ref.kind !== 'file' || file.mediaType) throw new Error('Tool file format mismatch')
        parseDto(ToolFileRefSchema, ref)
        resources.readText(projectId, file.id)
        modelContent.push({ type: 'text', text: JSON.stringify({ name: file.name, ref }) })
        return { type: 'file', ref }
      })
      return { content: resolved, modelContent }
    },
  }
}

/** Attachments keep their authorization and model checks at the image storage boundary. */
export const bindToolAttachments = (
  resources: Pick<ProfileScopeResources, 'scope'> & { importChatImages?: WorkspaceResources['importChatImages'] },
  projectId: string,
  options: { signal: AbortSignal; authorized: () => boolean; model: () => ModelRoute | undefined; handle: ToolContext['attachments']['handle'] },
): ToolContext['attachments'] => ({
  handle: options.handle,
  saveImages: async (images) => {
    options.signal.throwIfAborted()
    if (!options.model()?.input.includes('image')) throw new Error('当前模型未声明图片输入能力')
    if (!options.authorized() || !resources.importChatImages) throw new Error('图片存储权限不可用')
    const files = await resources.importChatImages({ ...resources.scope, projectId }, images)
    options.signal.throwIfAborted()
    if (!options.authorized()) throw new Error('图片授权已撤销')
    return files.map((file) => file.image!)
  },
})
export const bindToolInputs = (
  resources: Pick<ProfileScopeResources, 'projectSnapshot'> & Pick<WorkspaceResources, 'readText'>,
  projectId: string,
  options: {
    signal: AbortSignal
    authorized: () => boolean
    allowed: string[]
    used: (ids: string[]) => void
  },
): ToolContext['inputs'] => ({
  list: () => {
    options.signal.throwIfAborted()
    if (!options.authorized()) throw new Error('Input authority unavailable')
    const files = resources
      .projectSnapshot(projectId)!
      .files.filter((file) => file.readable && options.allowed.includes(file.id))
      .map(({ id, name, bytes }) => ({ id, name, bytes }))
    options.used(files.map((file) => file.id))
    return files
  },
  readText: (fileId) => {
    options.signal.throwIfAborted()
    if (!options.authorized() || !options.allowed.includes(fileId)) throw new Error('Input authority unavailable')
    const text = resources.readText(projectId, fileId)
    options.used([fileId])
    return text
  },
})
