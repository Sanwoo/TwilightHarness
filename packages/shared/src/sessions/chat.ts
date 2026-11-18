import { Type, type Static } from 'typebox'
import { Value } from 'typebox/value'
import { Sha256Schema } from '../common/hash.js'
import type { IpcMethod, IpcMethodsBridge } from '../common/ipc-contract.js'
import { LocalId, LocalName, Revision } from '../common/identity.js'
import { ScopeInput } from '../common/ipc-contract.js'
import { ImageAttachmentRefSchema } from '../capabilities/tools.js'
import { ImageMediaTypeSchema, imageAdmissionLimits } from '../resources/images.js'

const exact = { additionalProperties: false }
export const ChatImageSourceSchema = Type.Object({ id: LocalId, hash: Sha256Schema, bytes: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }) }, exact)
export type ChatImageSource = Static<typeof ChatImageSourceSchema>
export const ChatFileSchema = Type.Object(
  {
    kind: Type.Literal('file'),
    id: LocalId,
    label: LocalName,
    version: Revision,
    hash: Sha256Schema,
    bytes: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
    mediaType: Type.Optional(ImageMediaTypeSchema),
    image: Type.Optional(ImageAttachmentRefSchema),
    imageSource: Type.Optional(ChatImageSourceSchema),
  },
  exact,
)
export const ChatReferenceSchema = Type.Union([
  ChatFileSchema,
  Type.Object({ kind: Type.Literal('folder'), id: LocalId, label: LocalName, files: Type.Array(ChatFileSchema, { maxItems: 100 }) }, exact),
  Type.Object({ kind: Type.Literal('session'), id: LocalId, label: Type.String({ minLength: 1, maxLength: 160 }), taskId: LocalId, version: Revision, attempt: Revision }, exact),
])
export type ChatFile = Static<typeof ChatFileSchema>
export type ChatReference = Static<typeof ChatReferenceSchema>
export const ChatAttachmentSchema = Type.Object(
  {
    id: LocalId,
    name: LocalName,
    state: Type.Union([Type.Literal('preparing'), Type.Literal('ready'), Type.Literal('failed')]),
    file: Type.Optional(ChatFileSchema),
    error: Type.Optional(Type.String({ maxLength: 300 })),
  },
  exact,
)
export type ChatAttachment = Static<typeof ChatAttachmentSchema>
export const chatInputItemLimit = 128
export const ChatDocumentSchema = Type.Object(
  {
    version: Type.Literal(1),
    submissionId: Type.Optional(LocalId),
    mode: Type.Optional(Type.Union([Type.Literal('fake'), Type.Literal('real')])),
    parts: Type.Array(Type.Union([Type.Object({ kind: Type.Literal('text'), text: Type.String({ maxLength: 8000 }) }, exact), ChatReferenceSchema]), { maxItems: chatInputItemLimit }),
    // Keep the serialization bound stable when new-upload admission limits tighten.
    attachments: Type.Array(ChatAttachmentSchema, { maxItems: 20 }),
  },
  exact,
)
export type ChatDocument = Static<typeof ChatDocumentSchema>
/** Inbox identity and model context retain each occurrence, with attachments following the editor parts. */
export const chatInputContent = (document: ChatDocument): ChatDocument['parts'] => [...document.parts, ...document.attachments.flatMap((item) => (item.file ? [item.file] : []))]
/** Include every image occurrence in the current message, including folder references. */
export const chatImageFiles = (document: ChatDocument): ChatFile[] =>
  chatInputContent(document)
    .flatMap((part) => (part.kind === 'file' ? [part] : part.kind === 'folder' ? part.files : []))
    .filter((file) => !!file.mediaType)
/** Create an independent, versioned draft from ordinary text. */
export const chatDocument = (text = ''): ChatDocument => ({ version: 1, parts: text ? [{ kind: 'text', text }] : [], attachments: [] })
/** Keep display text separate from the stable reference identities sent to main. */
export const chatText = (document: ChatDocument): string => document.parts.map((part): string => (part.kind === 'text' ? part.text : `@${part.label}`)).join('')
/** Validate aggregate bounds as well as the closed serialization vocabulary. */
export const parseChatDocument = (value: unknown): ChatDocument => {
  if (!Value.Check(ChatDocumentSchema, value)) throw new Error('无效的输入格式。')
  const document = value
  if (chatText(document).length > 8000 || JSON.stringify(document).length > 48000 || new Set(document.attachments.map((item): string => item.id)).size !== document.attachments.length)
    throw new Error('输入超过限额或附件身份重复。')
  return document
}
export const ChatScopeSchema = Type.Object({ ...ScopeInput.properties, projectId: LocalId, conversationId: LocalId }, exact)
export type ChatScope = Static<typeof ChatScopeSchema>
export const ChatDraftSchema = Type.Object({ revision: Revision, document: ChatDocumentSchema, issues: Type.Array(Type.String({ maxLength: 300 }), { maxItems: 138 }) }, exact)
export type ChatDraft = Static<typeof ChatDraftSchema>
export const ChatSaveInput = Type.Object({ ...ChatScopeSchema.properties, expectedRevision: Revision, document: ChatDocumentSchema }, exact)
export const ChatQueryInput = Type.Object({ ...ChatScopeSchema.properties, query: Type.String({ maxLength: 160 }) }, exact)
export const ChatCandidatesSchema = Type.Array(ChatReferenceSchema, { maxItems: 30 })
export const ChatPrepareInput = Type.Object(
  { ...ChatScopeSchema.properties, id: LocalId, document: ChatDocumentSchema, mode: Type.Optional(Type.Union([Type.Literal('fake'), Type.Literal('real')])) },
  exact,
)
export const ChatPreparedSchema = Type.Object({ id: LocalId, text: Type.String({ maxLength: 8000 }) }, exact)
export const ChatReadInput = Type.Object({ ...ChatScopeSchema.properties, taskId: LocalId, taskVersion: Revision }, exact)
export const ChatRestoreInput = Type.Object({ ...ChatScopeSchema.properties, id: LocalId }, exact)
export const ChatReadSchema = Type.Union([ChatDocumentSchema, Type.Null()])
export const ChatImportInput = Type.Object({ ...ChatScopeSchema.properties, paths: Type.Array(Type.String({ minLength: 1, maxLength: 32768 }), { maxItems: imageAdmissionLimits.count }) }, exact)
export const ChatImageInput = Type.Object(
  {
    ...ChatScopeSchema.properties,
    images: Type.Array(Type.Object({ name: LocalName, data: Type.String({ maxLength: Math.ceil(imageAdmissionLimits.fileBytes / 3) * 4 }), mediaType: ImageMediaTypeSchema }, exact), {
      minItems: 1,
      maxItems: imageAdmissionLimits.count,
    }),
  },
  exact,
)
export const ChatImageReadInput = Type.Object({ ...ChatScopeSchema.properties, image: ImageAttachmentRefSchema }, exact)
export const ChatImageReadSchema = Type.Object({ data: Type.String(), mediaType: ImageMediaTypeSchema }, exact)
export const ChatImportsSchema = Type.Array(ChatAttachmentSchema, { maxItems: imageAdmissionLimits.count })
export const chatChannels = {
  load: 'chat:load',
  save: 'chat:save',
  query: 'chat:query',
  prepare: 'chat:prepare',
  read: 'chat:read',
  restore: 'chat:restore',
  choose: 'chat:choose',
  import: 'chat:import',
  image: 'chat:image',
  readImage: 'chat:read-image',
} as const
export interface ChatBridge extends IpcMethodsBridge<typeof chatMethods> {
  importChatFiles: (input: ChatScope, files: File[]) => Promise<ChatAttachment[]>
}

export const chatMethods = {
  loadChatDraft: { channel: chatChannels.load, input: ChatScopeSchema, output: ChatDraftSchema },
  saveChatDraft: { channel: chatChannels.save, input: ChatSaveInput, output: ChatDraftSchema },
  queryChatReferences: { channel: chatChannels.query, input: ChatQueryInput, output: ChatCandidatesSchema },
  prepareChatInput: { channel: chatChannels.prepare, input: ChatPrepareInput, output: ChatPreparedSchema },
  restoreChatInput: { channel: chatChannels.restore, input: ChatRestoreInput, output: ChatReadSchema },
  readChatInput: { channel: chatChannels.read, input: ChatReadInput, output: ChatReadSchema },
  chooseChatFiles: { channel: chatChannels.choose, input: ChatScopeSchema, output: ChatImportsSchema },
  readChatImage: { channel: chatChannels.readImage, input: ChatImageReadInput, output: ChatImageReadSchema },
} as const satisfies Record<string, IpcMethod>
