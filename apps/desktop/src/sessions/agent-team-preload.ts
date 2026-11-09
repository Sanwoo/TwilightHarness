import { teamChannels, TeamAddressSchema, TeamActionInput, TeamViewSchema, TeamReceiptSchema, type TeamBridge } from '@workspace/shared'
import { validatedInvoke, validatedSubscribe } from '../ipc/preload-invoke.ts'

export const teamBridge: TeamBridge = {
  getTeam: validatedInvoke(teamChannels.read, TeamAddressSchema, TeamViewSchema),
  actOnTeam: validatedInvoke(teamChannels.act, TeamActionInput, TeamReceiptSchema),
  onTeamChanged: validatedSubscribe(teamChannels.changed, () => undefined),
}
