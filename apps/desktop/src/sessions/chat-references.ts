/** Trusted Chat reference validation: snapshots, image sources and completed session history stay authoritative. */
import { type ChatDraft, type ChatFile, type ChatReference, type ChatDocument } from '@workspace/shared/sessions'
import { type LocalFile } from '@workspace/shared/shell'
import { type TaskState } from '@workspace/shared/tasks'
import type { ChatServiceResources } from './chat-service.ts'
import { verifyPiInputs } from '../execution/agent/pi-verifier.ts'
import { ImageAttachmentError } from '../resources/attachments/chat-image.ts'
import { LocalOperationError } from '../kernel/errors/domain-error.ts'
import { readHistoryPin } from './history-pin.ts'

/** Convert safe imported metadata into a version-pinned reference. */
export const chatFile = (file: LocalFile): ChatFile => ({
  kind: 'file',
  id: file.id,
  label: file.name,
  version: file.version,
  hash: file.hash,
  ...(file.mediaType ? { mediaType: file.mediaType } : {}),
  bytes: file.bytes,
})

/** Check immutable source inputs before exposing a completed local turn as reference context. */
export const checkedSession = (resources: ChatServiceResources, projectId: string, reference: Extract<ChatReference, { kind: 'session' }>): TaskState => {
  const identity = resources.conversations.identities().find((row): boolean => row.id === reference.id && row.projectId === projectId)
  const session = identity ? resources.conversations.findById(identity.id) : undefined
  if (!session || (session.rootTaskId !== reference.taskId && !session.turns.some((turn): boolean => turn.taskId === reference.taskId)))
    throw new LocalOperationError('会话来源不再可读，请移除引用的会话或重新选择。')
  const task = resources.readTaskVersion(reference.taskId, reference.version)
  if (task.projectId !== projectId || task.owner_device_id !== session.ownerDeviceId || task.attempt !== reference.attempt || !task.agent || task.phase !== 'completed')
    throw new LocalOperationError('会话来源版本不再可读，请移除引用或重新选择已完成轮次。')
  const project = resources.projectSnapshot(projectId)
  for (const source of [task, ...(task.conversation?.history ?? []).map((pin): TaskState => readHistoryPin(resources, projectId, pin))]) {
    if (source.projectId !== projectId || source.owner_device_id !== task.owner_device_id || !source.agent) throw new LocalOperationError('会话历史归属已改变，请移除该会话引用。')
    verifyPiInputs(resources.registry, source, source.agent, project)
  }
  return task
}

/** Revalidate one image reference identity, trusted source and snapshot read. */
const checkImageReference = (resources: ChatServiceResources, projectId: string, reference: Extract<ChatReference, { kind: 'file' }>, readSnapshot: boolean): ChatReference => {
  const image = reference.image
  if (!image) return reference
  if (reference.id !== image.fileId || reference.hash !== image.hash || reference.version !== image.version || reference.mediaType !== image.mediaType || reference.bytes !== image.bytes)
    throw new LocalOperationError('图片引用身份不一致。')
  if (!reference.imageSource) throw new ImageAttachmentError('INVALID_ATTACHMENT_REF', '图片缺少可信源信息，请重新添加图片。')
  if (readSnapshot) resources.readImageAttachment(projectId, image)
  return { ...reference, label: resources.readImageSourceLabel(projectId, image, reference.imageSource) }
}

/** Match a plain file against the exact readable project snapshot version. */
const checkPlainFileReference = (resources: ChatServiceResources, projectId: string, reference: Extract<ChatReference, { kind: 'file' }>, readSnapshot: boolean): ChatReference => {
  const project = resources.projectSnapshot(projectId)
  if (!project) throw new LocalOperationError('项目不存在或不可访问，请刷新工作区后重试。')
  const file = project.files.find(
    (file): boolean => file.id === reference.id && file.version === reference.version && file.hash === reference.hash && file.readable && file.mediaType === reference.mediaType,
  )
  if (!file) throw new LocalOperationError('文件已撤权或快照版本不可用，请重新添加该引用。')
  if (readSnapshot) {
    if (file.mediaType) resources.readChatImage(projectId, file.id)
    else resources.readText(projectId, file.id)
  }
  return chatFile(file)
}

/** Recheck frozen folder membership while keeping imported names presentation-only. */
const checkFolderReference = (resources: ChatServiceResources, projectId: string, reference: Extract<ChatReference, { kind: 'folder' }>, readSnapshot: boolean): ChatReference => {
  const project = resources.projectSnapshot(projectId)
  if (!project) throw new LocalOperationError('项目不存在或不可访问，请刷新工作区后重试。')
  const grant = project.grants.find((grant): boolean => grant.id === reference.id && grant.active)
  if (!grant || !project.permissions.fileAccess || !reference.files.length) throw new LocalOperationError('文件夹已撤权或没有可读快照，请重新授权或移除该引用。')
  const grantFileIds = new Set(project.files.filter((item): boolean => item.grantId === grant.id).map((item): string => item.id))
  if (reference.files.some((file): boolean => !grantFileIds.has(file.id))) throw new LocalOperationError('文件夹成员归属已改变，请重新选择该文件夹引用。')
  return {
    ...reference,
    label: grant.name,
    files: reference.files.map((file): ChatFile => checkChatReference(resources, projectId, file, readSnapshot) as ChatFile),
  }
}

/** Revalidate exact file versions and frozen folder membership; names are presentation only. */
export const checkChatReference = (resources: ChatServiceResources, projectId: string, reference: ChatReference, readSnapshot = true): ChatReference => {
  if (reference.kind === 'file') {
    if (reference.image) return checkImageReference(resources, projectId, reference, readSnapshot)
    return checkPlainFileReference(resources, projectId, reference, readSnapshot)
  }
  if (reference.kind === 'folder') return checkFolderReference(resources, projectId, reference, readSnapshot)
  checkedSession(resources, projectId, reference)
  return {
    ...reference,
    label: resources.conversations.catalog().entries.find((entry): boolean => entry.id === reference.id)?.title ?? `会话 ${reference.id.slice(0, 8)}`,
  }
}

/** Restore durable editor data while retaining invalid references for explicit removal or retry. */
export const validateChatDraft = (
  resources: ChatServiceResources,
  projectId: string,
  value: ChatDocument,
  restoring = false,
  readSnapshot = true,
  markInvalidAttachments = true,
): Omit<ChatDraft, 'revision'> => {
  const document = structuredClone(value)
  const issues: string[] = []
  document.parts = document.parts.map((part): ChatDocument['parts'][number] => {
    if (part.kind === 'text') return part
    try {
      return checkChatReference(resources, projectId, part, readSnapshot)
    } catch {
      issues.push(`引用「${part.label}」不可用，请核验权限后重试或移除。`)
      return part
    }
  })
  document.attachments = document.attachments.map((item) => {
    if (restoring && item.state === 'preparing') return { ...item, state: 'failed' as const, error: '准备被中断，请重新选择文件重试。' }
    if (item.state !== 'ready' || !item.file) {
      issues.push(`附件「${item.name}」尚未准备完成。`)
      return item
    }
    try {
      const file = checkChatReference(resources, projectId, item.file, readSnapshot) as ChatFile
      return { ...item, name: file.label, file }
    } catch {
      issues.push(`附件「${item.name}」已撤权或不可用。`)
      return markInvalidAttachments ? { ...item, state: 'failed' as const, error: '文件已撤权或快照不可用，请核验后重试。' } : item
    }
  })
  return { document, issues }
}
