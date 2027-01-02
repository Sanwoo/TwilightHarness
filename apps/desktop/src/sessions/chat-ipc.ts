import { imageAdmissionLimits } from '@workspace/shared/resources'
import { chatChannels, ChatImageInput, ChatImportInput, chatMethods, parseChatDocument, type ChatAttachment, type ChatScope } from '@workspace/shared/sessions'
import { dialog, ipcMain, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { Static } from 'typebox'
import type { ProfileController } from '../kernel/contracts/controller.ts'
import type { ProfileScopeResources, WorkspaceResources } from '../kernel/contracts/profile.ts'
import type { ChatServiceResources } from './chat-service.ts'
import { createIpcRegistration } from '../platform/ipc/ipc-registration.ts'
import { ImageAttachmentError } from '../resources/attachments/chat-image.ts'
import { LocalOperationError, localErrorMessage } from '../storage/local-error.ts'
import { checkChatProjectScope, checkChatScope, loadChatDraft, prepareChatInput, queryChatReferences, readChatSubmission, validateChatDraft } from './chat-service.ts'
import { readConversationTask } from './history-pin.ts'

/** Expose finite editor operations through the existing authenticated main queue. */
type ChatIpcResources = ChatServiceResources & Pick<ProfileScopeResources, 'revision'> & Pick<WorkspaceResources, 'importChatImages' | 'importChatPaths'>
type ChatMethodInput<K extends keyof typeof chatMethods> = Static<(typeof chatMethods)[K]['input']>
type ChatUse = <T>(action: (resources: ChatIpcResources) => T | Promise<T>) => Promise<T>

/** Return one explicit outcome per chosen file, never an invented ready state. */
const importChatPaths = async (resources: ChatIpcResources, input: ChatScope, paths: string[]): Promise<ChatAttachment[]> => {
  checkChatScope(resources, input)
  const names = paths.map(
    (path) =>
      basename(path)
        .replace(/[\p{Cc}/\\]/gu, '_')
        .slice(0, 160) || '附件',
  )
  try {
    const files = await resources.importChatPaths(input, paths)
    return files.map((file, index): ChatAttachment => ({ id: randomUUID(), name: names[index]!, state: 'ready', file }))
  } catch (error: unknown) {
    const message = localErrorMessage(error, '准备失败：请核验目录授权、有效 UTF-8 文本或 PNG/JPEG/WebP/GIF 图片后重试。')
    return names.map((name): ChatAttachment => ({ id: randomUUID(), name, state: 'failed', error: message.slice(0, 300) }))
  }
}

/** Persist new drafts without the retired execution-mode field while still reading legacy documents. */
const withoutLegacyMode = (document: import('@workspace/shared/sessions').ChatDocument): import('@workspace/shared/sessions').ChatDocument => {
  const { mode: _legacyMode, ...clean } = document
  return parseChatDocument(clean)
}

const saveChatDraftAction = async (resources: ChatIpcResources, input: ChatMethodInput<'saveChatDraft'>) => {
  checkChatScope(resources, input)
  const document = withoutLegacyMode(parseChatDocument(input.document))
  const blob = resources.writeArtifact(input, Buffer.from(JSON.stringify(document)))
  const saved = await resources.conversations.saveChatDraft({ projectId: input.projectId, conversationId: input.conversationId, revision: input.expectedRevision, blob }, input.expectedRevision)
  return { revision: saved.revision, document, issues: [] }
}

const restoreChatInputAction = (resources: ChatIpcResources, input: ChatMethodInput<'restoreChatInput'>) => {
  checkChatScope(resources, input)
  return withoutLegacyMode(validateChatDraft(resources, input.projectId, readChatSubmission(resources, input.projectId, input.id, input.conversationId).document, true).document)
}

const readChatInputAction = (resources: ChatIpcResources, input: ChatMethodInput<'readChatInput'>) => {
  checkChatScope(resources, input)
  const task = readConversationTask(resources, input).task
  const document = task.agent?.chatInputId ? readChatSubmission(resources, input.projectId, task.agent.chatInputId).document : null
  // Historical labels remain attributable; file opening always performs a fresh resource check.
  return document ? withoutLegacyMode(validateChatDraft(resources, input.projectId, document).document) : null
}

const importChatImagesAction = async (resources: ChatIpcResources, input: Static<typeof ChatImageInput>) => {
  checkChatScope(resources, input)
  if (input.images.reduce((sum, image) => sum + image.data.length, 0) > Math.ceil(imageAdmissionLimits.messageBytes / 3) * 4 + input.images.length * 4)
    throw new ImageAttachmentError('MESSAGE_IMAGES_TOO_LARGE', '图片源文件合计最多 200 MiB。')
  const uploads = input.images.map((image) => {
    const data = Buffer.from(image.data, 'base64')
    if (!data.length || data.toString('base64') !== image.data) throw new ImageAttachmentError('INVALID_IMAGE_BASE64', '图片编码无效，请重新添加图片。')
    return { name: image.name, data, mediaType: image.mediaType }
  })
  const files = await resources.importChatImages(input, uploads)
  return files.map((file): ChatAttachment => ({ id: randomUUID(), name: file.label, state: 'ready', file }))
}

const readChatImageAction = (resources: ChatIpcResources, input: ChatMethodInput<'readChatImage'>) => {
  checkChatProjectScope(resources, input)
  const image = resources.readImageAttachment(input.projectId, input.image)
  return { data: image.data.toString('base64'), mediaType: image.mediaType }
}

const chooseChatFilesAction = async (use: ChatUse, window: BrowserWindow, input: ChatMethodInput<'chooseChatFiles'>): Promise<ChatAttachment[]> => {
  const revision = await use((resources) => {
    checkChatScope(resources, input)
    return resources.revision()
  })
  const result = await dialog.showOpenDialog(window, {
    title: '选择附件',
    properties: ['openFile', 'multiSelections', 'dontAddToRecent'],
  })
  return use((resources) => {
    checkChatScope(resources, input)
    if (resources.revision() !== revision) throw new LocalOperationError('项目状态已改变，请重新选择附件。')
    if (result.filePaths.length > imageAdmissionLimits.count) throw new LocalOperationError('最多选择 20 个附件。')
    return result.canceled ? [] : importChatPaths(resources, input, result.filePaths)
  })
}

export const registerChatIpc = (controller: ProfileController, window: BrowserWindow, url: string): (() => void) => {
  const fallback = '输入操作未完成，请检查会话、引用授权、限额或本机存储后重试。'
  const registration = createIpcRegistration(ipcMain, window, url, {
    fallback,
    message: (error) => localErrorMessage(error, fallback),
    preserveCause: true,
  })
  /** Sanitize storage causes and native paths at the process boundary. */
  const use: ChatUse = (action) => controller.use(action)

  registration.method(chatMethods.loadChatDraft, (input) => use((resources) => loadChatDraft(resources, input)))
  registration.method(chatMethods.queryChatReferences, (input) => use((resources) => queryChatReferences(resources, input)))
  registration.method(chatMethods.saveChatDraft, (input) => use((resources) => saveChatDraftAction(resources, input)))
  registration.method(chatMethods.prepareChatInput, (input) => use((resources) => prepareChatInput(resources, input)))
  registration.method(chatMethods.restoreChatInput, (input) => use((resources) => restoreChatInputAction(resources, input)))
  registration.method(chatMethods.readChatInput, (input) => use((resources) => readChatInputAction(resources, input)))
  registration.input(chatChannels.image, ChatImageInput, (input) => use((resources) => importChatImagesAction(resources, input)))
  registration.method(chatMethods.readChatImage, (input) => use((resources) => readChatImageAction(resources, input)))
  registration.input(chatChannels.import, ChatImportInput, (input) => use((resources) => importChatPaths(resources, input, input.paths)))
  registration.method(chatMethods.chooseChatFiles, async (input) => chooseChatFilesAction(use, window, input))
  return registration.dispose
}
