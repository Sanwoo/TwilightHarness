import { ipcRenderer, webUtils } from 'electron'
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
  imageAdmissionLimits,
  ImageMediaTypeSchema,
  ChatDraftSchema,
  ChatCandidatesSchema,
  ChatImportsSchema,
  ChatReadSchema,
  ChatPreparedSchema,
  parseDto,
  type ChatBridge,
} from '@workspace/shared'
import { Value } from 'typebox/value'
import { validatedInvoke } from '../ipc/preload-invoke.ts'

/** Keep native file paths inside preload/main; renderer receives safe snapshot identities only. */
export const chatBridge: ChatBridge = {
  loadChatDraft: validatedInvoke(chatChannels.load, ChatScopeSchema, ChatDraftSchema),
  saveChatDraft: validatedInvoke(chatChannels.save, ChatSaveInput, ChatDraftSchema),
  queryChatReferences: validatedInvoke(chatChannels.query, ChatQueryInput, ChatCandidatesSchema),
  prepareChatInput: validatedInvoke(chatChannels.prepare, ChatPrepareInput, ChatPreparedSchema),
  restoreChatInput: validatedInvoke(chatChannels.restore, ChatRestoreInput, ChatReadSchema),
  readChatInput: validatedInvoke(chatChannels.read, ChatReadInput, ChatReadSchema),
  chooseChatFiles: validatedInvoke(chatChannels.choose, ChatScopeSchema, ChatImportsSchema),
  readChatImage: validatedInvoke(chatChannels.readImage, ChatImageReadInput, ChatImageReadSchema),
  /** Accept explicit browser File handles; paths remain confined to preload and main. */
  importChatFiles: async (input, files) => {
    if (files.length > imageAdmissionLimits.count) throw new Error('最多添加 20 个附件。')
    const images = files.filter((file) => file.type.startsWith('image/'))
    if (images.some((file) => !Value.Check(ImageMediaTypeSchema, file.type))) throw new Error('仅支持 PNG、JPEG、WebP、GIF 图片。')
    if (images.some((file) => !file.size || file.size > imageAdmissionLimits.fileBytes)) throw new Error('单张图片最多 50 MiB，且不能为空。')
    if (images.reduce((sum, file) => sum + file.size, 0) > imageAdmissionLimits.messageBytes) throw new Error('图片源文件合计最多 200 MiB。')
    const selected = files.map((file) => ({ file, path: webUtils.getPathForFile(file) }))
    const native = selected.filter((entry) => entry.path)
    const pasted = selected.filter((entry) => !entry.path)
    const result = native.length ? parseDto(ChatImportsSchema, await ipcRenderer.invoke(chatChannels.import, parseDto(ChatImportInput, { ...input, paths: native.map((entry) => entry.path) }))) : []
    const uploads = await Promise.all(
      pasted.map(async ({ file }) => {
        if (!Value.Check(ImageMediaTypeSchema, file.type)) throw new Error('粘贴附件必须是 PNG、JPEG、WebP、GIF 图片。')
        const data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = (): void => resolve(String(reader.result).split(',')[1] ?? '')
          reader.onerror = (): void => reject(new Error('图片读取失败，请重新添加。'))
          reader.readAsDataURL(file)
        })
        return { name: file.name.replace(/[\p{Cc}/\\]/gu, '_').slice(0, 160) || '图片', mediaType: file.type, data }
      }),
    )
    const imported = uploads.length ? parseDto(ChatImportsSchema, await ipcRenderer.invoke(chatChannels.image, parseDto(ChatImageInput, { ...input, images: uploads }))) : []
    return selected.map((entry) => (entry.path ? result[native.indexOf(entry)]! : imported[pasted.indexOf(entry)]!))
  },
}
