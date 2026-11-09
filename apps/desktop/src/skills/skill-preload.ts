import { skillChannels, SkillCatalogInput, SkillReadInput, SkillCatalogSchema, SkillReadSchema, type SkillBridge } from '@workspace/shared'
import { validatedInvoke, validatedSubscribe } from '../ipc/preload-invoke.ts'

export const skillBridge: SkillBridge = {
  getSkillCatalog: validatedInvoke(skillChannels.catalog, SkillCatalogInput, SkillCatalogSchema),
  readSkill: validatedInvoke(skillChannels.read, SkillReadInput, SkillReadSchema),
  onSkillsChanged: validatedSubscribe(skillChannels.changed, () => undefined),
}
