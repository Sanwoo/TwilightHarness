import type { IpcBridge } from '../common/ipc-contract.js'
import { Type, type Static } from 'typebox'
import { LocalId, Revision, ScopeInput } from '../common/local.js'
import { ImageAttachmentRefSchema } from '../common/tools.js'

const exact = { additionalProperties: false }
const identity = { page: LocalId, observation: Revision }
const target = { ...identity, element_ref: LocalId }
const url = Type.String({ minLength: 1, maxLength: 4096 })
/** Native browser operations use Host-issued page and node identities, never selectors or scripts. */
export const BrowserInputSchema = Type.Union([
  Type.Object({ action: Type.Literal('observe'), page: Type.Optional(LocalId) }, exact),
  Type.Object({ action: Type.Literal('navigate'), ...identity, url }, exact),
  Type.Object({ action: Type.Literal('click'), ...target, download: Type.Optional(Type.Boolean()) }, exact),
  Type.Object({ action: Type.Literal('fill'), ...target, value: Type.String({ maxLength: 8000 }) }, exact),
  Type.Object({ action: Type.Literal('select'), ...target, values: Type.Array(Type.String({ maxLength: 1000 }), { minItems: 1, maxItems: 20 }) }, exact),
  Type.Object({ action: Type.Literal('press'), ...target, key: Type.String({ minLength: 1, maxLength: 80 }) }, exact),
  Type.Object({ action: Type.Literal('upload'), ...target, fileId: LocalId }, exact),
  Type.Object({ action: Type.Literal('wait'), ...identity, milliseconds: Type.Integer({ minimum: 0, maximum: 10000 }) }, exact),
  Type.Object({ action: Type.Literal('screenshot'), ...identity }, exact),
  Type.Object({ action: Type.Literal('tabs') }, exact),
  Type.Object({ action: Type.Literal('new_tab'), url: Type.Optional(url) }, exact),
  Type.Object({ action: Type.Literal('select_tab'), ...identity }, exact),
  Type.Object({ action: Type.Literal('close_tab'), ...identity }, exact),
  Type.Object({ action: Type.Literal('takeover') }, exact),
])
export type BrowserInput = Static<typeof BrowserInputSchema>
export const browserToolSchemas = { browser: BrowserInputSchema } as const
export const BrowserHandoffSchema = Type.Object(
  {
    owner: LocalId,
    page: LocalId,
    operationVersion: Revision,
    reason: Type.Enum(['login', 'captcha', 'unknown_action', 'user_takeover', 'session_lost']),
    status: Type.Enum(['active', 'waiting_human', 'requires_review']),
    actionState: Type.Enum(['settled', 'unknown']),
  },
  exact,
)
export type BrowserHandoff = Static<typeof BrowserHandoffSchema>
export const BrowserDownloadSchema = Type.Object(
  { id: LocalId, name: Type.String({ maxLength: 160 }), path: Type.String({ minLength: 1, maxLength: 32768 }), source: url, hash: Type.String({ pattern: '^[a-f0-9]{64}$' }), bytes: Revision },
  exact,
)
export type BrowserDownload = Static<typeof BrowserDownloadSchema>
export const BrowserTabSchema = Type.Object({ page: LocalId, observation: Revision, title: Type.String({ maxLength: 300 }), url: Type.String({ maxLength: 4096 }), active: Type.Boolean() }, exact)
export const BrowserObservationSchema = Type.Object(
  {
    protocol: Type.Literal(1),
    status: Type.Enum(['observed', 'human_required', 'unavailable']),
    page: Type.String({ maxLength: 128 }),
    observation: Revision,
    untrusted: Type.Literal(true),
    text: Type.String({ maxLength: 16000 }),
    elements: Type.Array(Type.Object({ element_ref: LocalId, role: Type.String({ maxLength: 80 }), name: Type.String({ maxLength: 300 }) }, exact), { maxItems: 100 }),
    tabs: Type.Array(BrowserTabSchema, { maxItems: 20 }),
    downloads: Type.Array(BrowserDownloadSchema, { maxItems: 100 }),
    screenshot: Type.Optional(ImageAttachmentRefSchema),
  },
  exact,
)
export type BrowserObservation = Static<typeof BrowserObservationSchema>
export const BrowserViewSchema = Type.Object(
  {
    available: Type.Boolean(),
    actionState: Type.Enum(['settled', 'unknown']),
    paused: Type.Boolean(),
    busy: Type.Boolean(),
    reason: Type.String({ maxLength: 80 }),
    tabs: Type.Array(BrowserTabSchema, { maxItems: 20 }),
    downloads: Type.Array(BrowserDownloadSchema, { maxItems: 100 }),
    screenshots: Type.Array(ImageAttachmentRefSchema, { maxItems: 20 }),
  },
  exact,
)
export type BrowserView = Static<typeof BrowserViewSchema>
export const BrowserScopeSchema = Type.Object({ ...ScopeInput.properties, projectId: LocalId, conversationId: LocalId, taskId: LocalId, owner: Type.Optional(LocalId) }, exact)
export type BrowserScope = Static<typeof BrowserScopeSchema>
export const BrowserControlSchema = Type.Object({ ...BrowserScopeSchema.properties, action: Type.Enum(['takeover', 'resume', 'close', 'screenshot']) }, exact)
export type BrowserControl = Static<typeof BrowserControlSchema>
export const BrowserImageInput = Type.Object({ ...BrowserScopeSchema.properties, id: LocalId }, exact)
export const BrowserImageSchema = Type.Object({ mediaType: ImageAttachmentRefSchema.properties.mediaType, data: Type.String({ maxLength: 20 * 1024 * 1024 }) }, exact)
export type BrowserImage = Static<typeof BrowserImageSchema>
export const browserInputs = {
  getBrowserImage: BrowserImageInput,
  getBrowserView: BrowserScopeSchema,
  controlBrowser: BrowserControlSchema,
} as const
export const browserOutputs = {
  getBrowserImage: BrowserImageSchema,
  getBrowserView: BrowserViewSchema,
  controlBrowser: BrowserViewSchema,
} as const
export const browserMethodChannels = {
  getBrowserImage: 'browser:image',
  getBrowserView: 'browser:view',
  controlBrowser: 'browser:control',
} as const satisfies Record<keyof typeof browserInputs, string>
export const browserChannels = { view: browserMethodChannels.getBrowserView, control: browserMethodChannels.controlBrowser, image: browserMethodChannels.getBrowserImage } as const

export type BrowserBridge = IpcBridge<typeof browserInputs, typeof browserOutputs>
