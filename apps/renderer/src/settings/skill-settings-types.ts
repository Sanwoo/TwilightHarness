import type { SkillBridge } from '@workspace/shared/capabilities'

export type Catalog = Awaited<ReturnType<SkillBridge['getSkillCatalog']>>
export type Loaded = Awaited<ReturnType<SkillBridge['readSkill']>>
