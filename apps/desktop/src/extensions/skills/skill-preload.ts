import type { SkillBridge } from '@workspace/shared'
import { skillChannels, skillMethods } from '@workspace/shared/capabilities'
import { validatedMethods, validatedSubscribe } from '../../app/ipc/preload-invoke.ts'

export const skillBridge: SkillBridge = {
  ...validatedMethods(skillMethods),
  onSkillsChanged: validatedSubscribe(skillChannels.changed, () => undefined),
}
