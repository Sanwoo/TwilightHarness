import type { SkillBridge } from '@workspace/shared'

export type Catalog = Awaited<ReturnType<SkillBridge['getSkillCatalog']>>
export type Loaded = Awaited<ReturnType<SkillBridge['readSkill']>>
