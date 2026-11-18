import { Type } from 'typebox'
import { LocalId } from '../common/identity.js'
import type { IpcMethod, IpcMethodsBridge } from '../common/ipc-contract.js'
import { ScopeInput } from '../common/ipc-contract.js'
import { SkillSummarySchema } from './capability-state.js'
import { SkillDiagnosticSchema } from './skills.js'

const exact = { additionalProperties: false }
export const SkillCatalogSchema = Type.Object(
  { skills: Type.Array(SkillSummarySchema, { maxItems: 1024 }), complete: Type.Boolean(), diagnostics: Type.Array(SkillDiagnosticSchema, { maxItems: 1024 }) },
  exact,
)
export const SkillCatalogInput = Type.Object({ ...ScopeInput.properties, projectId: Type.Optional(LocalId), refresh: Type.Optional(Type.Boolean()) }, exact)
export const SkillReadInput = Type.Object(
  { ...SkillCatalogInput.properties, name: Type.String({ minLength: 1, maxLength: 64 }), file: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })) },
  exact,
)
export const SkillReadSchema = Type.Object({ summary: SkillSummarySchema, file: Type.String(), text: Type.String({ maxLength: 65536 }), references: Type.Array(Type.String()) }, exact)
export const skillChannels = { catalog: 'skills:catalog', read: 'skills:read', changed: 'skills:changed' } as const
export const skillMethods = {
  getSkillCatalog: { channel: skillChannels.catalog, input: SkillCatalogInput, output: SkillCatalogSchema },
  readSkill: { channel: skillChannels.read, input: SkillReadInput, output: SkillReadSchema },
} as const satisfies Record<string, IpcMethod>
export type SkillBridge = IpcMethodsBridge<typeof skillMethods> & {
  onSkillsChanged: (listener: () => void) => () => void
}
