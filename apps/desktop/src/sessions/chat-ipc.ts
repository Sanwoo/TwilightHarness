import { localErrorMessage } from '../storage/local-error.ts'
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { ipcMain, dialog, type BrowserWindow } from 'electron'
import {
  chatChannels,
  ChatScopeSchema,
  ChatSaveInput,
  ChatQueryInput,
  ChatPrepareInput,
  ChatReadInput,
  ChatRestoreInput,
  ChatImportInput,
  ChatImageInput,
  ChatImageReadInput,
  ChatImageReadSchema,
  ChatDraftSchema,
  ChatCandidatesSchema,
  ChatImportsSchema,
  ChatReadSchema,
  ChatPreparedSchema,
  parseDto,
  parseChatDocument,
  type ChatAttachment,
  type ChatScope,
  imageAdmissionLimits,
} from '@workspace/shared'
import type { ProfileController } from '../app/profile-controller.ts'
import type { ProfileResources } from '../app/profile-services.ts'
import { createIpcRegistration } from '../ipc/ipc-registration.ts'
import { readConversationTask } from './history-pin.ts'
import { checkChatScope, checkChatProjectScope, loadChatDraft, queryChatReferences, prepareChatInput, readChatSubmission, validateChatDraft } from './chat-service.ts'
import { ImageAttachmentError } from '../resources/attachments/chat-image.ts'

/** Expose finite editor operations through the existing authenticated main queue. */
export const registerChatIpc = (controller: ProfileController, window: BrowserWindow, url: string): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  /** Sanitize storage causes and native paths at the process boundary. */
  const use = async <T>(action: (resources: ProfileResources) => T | Promise<T>): Promise<T> => {
    try {
      return await controller.use(action)
    } catch (error: unknown) {
      throw new Error(localErrorMessage(error, '输入操作未完成。请核验Profile、会话、引用授权、限额或本机存储后重试。'), { cause: error })
    }
  }
  /** Return one explicit outcome per chosen file, never an invented ready state. */
  const importPaths = async (resources: ProfileResources, input: ChatScope, paths: string[]): Promise<ChatAttachment[]> => {
    checkChatScope(resources, input)
    const names = paths.map(
      (path) =>
        basename(path)
          .replace(/[\p{Cc}/\\]/gu, '_')
          .slice(0, 160) || '附件',
    )
    try {
      const files = await resources.importChatPaths(input, paths)
      return parseDto(
        ChatImportsSchema,
        files.map((file, index) => ({ id: randomUUID(), name: names[index]!, state: 'ready', file })),
      )
    } catch (error: unknown) {
      const message = localErrorMessage(error, '准备失败：请核验目录授权、有效 UTF-8 文本或 PNG/JPEG/WebP/GIF 图片后重试。')
      return names.map((name): ChatAttachment => ({ id: randomUUID(), name, state: 'failed', error: message.slice(0, 300) }))
    }
  }

  registration.input(chatChannels.load, ChatScopeSchema, (input) => use((resources) => parseDto(ChatDraftSchema, loadChatDraft(resources, input))))
  registration.input(chatChannels.query, ChatQueryInput, (input) => use((resources) => parseDto(ChatCandidatesSchema, queryChatReferences(resources, input))))
  registration.input(chatChannels.save, ChatSaveInput, (input) =>
    use(async (resources) => {
      checkChatScope(resources, input)
      const document = parseChatDocument(input.document)
      const blob = resources.writeArtifact(input, Buffer.from(JSON.stringify(document)))
      const saved = await resources.conversations.saveChatDraft({ projectId: input.projectId, conversationId: input.conversationId, revision: input.expectedRevision, blob }, input.expectedRevision)
      return parseDto(ChatDraftSchema, { revision: saved.revision, document, issues: [] })
    }),
  )
  registration.input(chatChannels.prepare, ChatPrepareInput, (input) => use(async (resources) => parseDto(ChatPreparedSchema, await prepareChatInput(resources, input))))
  registration.input(chatChannels.restore, ChatRestoreInput, (input) =>
    use((resources) => {
      checkChatScope(resources, input)
      return parseDto(ChatReadSchema, validateChatDraft(resources, input.projectId, readChatSubmission(resources, input.projectId, input.id, input.conversationId).document, true).document)
    }),
  )
  registration.input(chatChannels.read, ChatReadInput, (input) =>
    use((resources) => {
      checkChatScope(resources, input)
      const task = readConversationTask(resources, input).task
      const document = task.agent?.chatInputId ? readChatSubmission(resources, input.projectId, task.agent.chatInputId).document : null
      // Historical labels remain attributable; file opening always performs a fresh resource check.
      return parseDto(ChatReadSchema, document ? validateChatDraft(resources, input.projectId, document).document : null)
    }),
  )
  registration.input(chatChannels.image, ChatImageInput, (input) =>
    use(async (resources) => {
      checkChatScope(resources, input)
      if (input.images.reduce((sum, image) => sum + image.data.length, 0) > Math.ceil(imageAdmissionLimits.messageBytes / 3) * 4 + input.images.length * 4)
        throw new ImageAttachmentError('MESSAGE_IMAGES_TOO_LARGE', '图片源文件合计最多 200 MiB。')
      const uploads = input.images.map((image) => {
        const data = Buffer.from(image.data, 'base64')
        if (!data.length || data.toString('base64') !== image.data) throw new ImageAttachmentError('INVALID_IMAGE_BASE64', '图片编码无效，请重新添加图片。')
        return { name: image.name, data, mediaType: image.mediaType }
      })
      const files = await resources.importChatImages(input, uploads)
      return parseDto(
        ChatImportsSchema,
        files.map((file) => ({ id: randomUUID(), name: file.label, state: 'ready', file })),
      )
    }),
  )
  registration.input(chatChannels.readImage, ChatImageReadInput, (input) =>
    use((resources) => {
      checkChatProjectScope(resources, input)
      const image = resources.readImageAttachment(input.projectId, input.image)
      return parseDto(ChatImageReadSchema, { data: image.data.toString('base64'), mediaType: image.mediaType })
    }),
  )
  registration.input(chatChannels.import, ChatImportInput, (input) => use((resources) => importPaths(resources, input, input.paths)))
  registration.input(chatChannels.choose, ChatScopeSchema, async (input) => {
    const revision = await use((resources) => {
      checkChatScope(resources, input)
      return resources.revision()
    })
    const result = await dialog.showOpenDialog(window, {
      title: '选择已授权目录中的附件（仅本机快照）',
      properties: ['openFile', 'multiSelections', 'dontAddToRecent'],
    })
    return use((resources) => {
      checkChatScope(resources, input)
      if (resources.revision() !== revision) throw new Error('项目状态已改变，请重新选择附件。')
      if (result.filePaths.length > imageAdmissionLimits.count) throw new Error('最多选择 20 个附件。')
      return result.canceled ? [] : importPaths(resources, input, result.filePaths)
    })
  })
  return registration.dispose
}
