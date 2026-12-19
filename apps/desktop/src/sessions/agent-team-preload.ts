import { teamChannels, teamMethods, type TeamBridge } from '@workspace/shared/tasks'
import { validatedMethods, validatedSubscribe } from '../platform/ipc/preload-invoke.ts'

export const teamBridge: TeamBridge = {
  ...validatedMethods(teamMethods),
  onTeamChanged: validatedSubscribe(teamChannels.changed, () => undefined),
}
