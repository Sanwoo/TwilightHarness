import { Type, type Static } from 'typebox'

export const ProfileIdSchema = Type.String({ pattern: '^[a-zA-Z0-9_-]{1,64}$' })
export const ProfileSummarySchema = Type.Object({ id: ProfileIdSchema, hasApiKey: Type.Boolean() }, { additionalProperties: false })
export type ProfileSummary = Static<typeof ProfileSummarySchema>
export const profileChannel = 'profile:summary'
export interface ProfileBridge {
  getProfile: () => Promise<ProfileSummary>
}
