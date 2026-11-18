import { Type, type Static } from 'typebox'
import type { IpcMethod, IpcMethodsBridge } from '../common/ipc-contract.js'

export const ProfileIdSchema = Type.String({ pattern: '^[a-zA-Z0-9_-]{1,64}$' })
export const ProfileSummarySchema = Type.Object({ id: ProfileIdSchema, hasApiKey: Type.Boolean() }, { additionalProperties: false })
export type ProfileSummary = Static<typeof ProfileSummarySchema>
export const profileChannel = 'profile:summary'
export type ProfileBridge = IpcMethodsBridge<typeof profileMethods>

export const profileMethods = {
  getProfile: { channel: profileChannel, input: Type.Object({}, { additionalProperties: false }), output: ProfileSummarySchema, noInput: true },
} as const satisfies Record<string, IpcMethod>
