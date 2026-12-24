import { Type, type Static } from 'typebox'
import { exact } from '../common/identity.js'

const path = Type.String({ minLength: 1, maxLength: 4096 })
export const SkillInvocationSchema = Type.Object({ modelInvocable: Type.Boolean(), userInvocable: Type.Boolean() }, exact)
export const SkillSourceSchema = Type.Object(
  { provider: Type.Literal('filesystem'), rootId: Type.String({ minLength: 1, maxLength: 128 }), scope: Type.Enum(['user', 'workspace']), root: path, path, base: path },
  exact,
)
export const SkillRootSchema = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 128 }),
    path,
    scope: Type.Enum(['user', 'workspace']),
    projectId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    enabled: Type.Boolean(),
  },
  exact,
)
export const SkillRootsSchema = Type.Array(SkillRootSchema, { maxItems: 32 })
export const SkillSettingsSchema = Type.Object({ revision: Type.Integer({ minimum: 0 }), roots: SkillRootsSchema }, exact)
export const SkillDiagnosticSchema = Type.Object({ rootId: Type.String(), path, message: Type.String({ maxLength: 1000 }), kind: Type.Enum(['io', 'invalid', 'watch']) }, exact)
export type SkillRoot = Static<typeof SkillRootSchema>
export type SkillSettings = Static<typeof SkillSettingsSchema>
export type SkillDiagnostic = Static<typeof SkillDiagnosticSchema>
