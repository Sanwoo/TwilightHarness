import { type SkillBridge, skillChannels, skillMethods } from '@workspace/shared/capabilities'
import { validatedMethods, validatedSubscribe } from '../../platform/ipc/preload-invoke.ts'

export const skillBridge: SkillBridge = {
  ...validatedMethods(skillMethods),
  onSkillsChanged: validatedSubscribe(skillChannels.changed, () => undefined),
}
