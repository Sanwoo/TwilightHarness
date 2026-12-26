import { Type, type Static } from 'typebox'
import { Sha256Schema } from '../common/hash.js'
import { ToolNameSchema } from './tools.js'
import { SkillDiagnosticSchema, SkillInvocationSchema, SkillSourceSchema } from './skills.js'
import { exact } from '../common/identity.js'

const name = Type.String({ minLength: 1, maxLength: 64, pattern: '^[a-z0-9][a-z0-9_-]*$' })
export const CapabilityPinSchema = Type.Object({ name, version: Type.String({ minLength: 1, maxLength: 40 }), hash: Sha256Schema }, exact)
export const ToolCapabilityPinSchema = Type.Object({ ...CapabilityPinSchema.properties, name: ToolNameSchema }, exact)
export type ToolCapabilityPin = Static<typeof ToolCapabilityPinSchema>
export const SkillUsagePinSchema = Type.Object({ ...CapabilityPinSchema.properties, source: Type.Optional(SkillSourceSchema), contentHash: Type.Optional(Sha256Schema) }, exact)
export const SkillSummarySchema = Type.Object(
  {
    ...CapabilityPinSchema.properties,
    source: Type.Optional(SkillSourceSchema),
    invocation: Type.Optional(SkillInvocationSchema),
    whenToUse: Type.Optional(Type.String({ maxLength: 2048 })),
    description: Type.String({ minLength: 1, maxLength: 1024 }),
    available: Type.Boolean(),
    reason: Type.String({ maxLength: 200 }),
  },
  exact,
)
export const ToolSummarySchema = Type.Object({ ...ToolCapabilityPinSchema.properties, description: Type.String({ maxLength: 500 }) }, exact)
const names = Type.Array(ToolNameSchema, { maxItems: 64, uniqueItems: true })
export const CapabilityStateSchema = Type.Object(
  {
    skills: Type.Array(SkillSummarySchema, { maxItems: 1024 }),
    skillsIncomplete: Type.Optional(Type.Boolean()),
    skillDiagnostics: Type.Optional(Type.Array(SkillDiagnosticSchema, { maxItems: 1024 })),
    tools: Type.Array(ToolSummarySchema, { maxItems: 64 }),
    enabled: names,
    pending: names,
    usedTools: names,
    usedSkills: Type.Array(
      Type.Object(
        {
          ...SkillUsagePinSchema.properties,
          files: Type.Array(Type.String({ maxLength: 4096 }), { maxItems: 64, uniqueItems: true }),
        },
        exact,
      ),
      { maxItems: 128 },
    ),
    discoveryCalls: Type.Integer({ minimum: 0, maximum: 12 }),
    loadCalls: Type.Integer({ minimum: 0, maximum: 12 }),
    contentBytes: Type.Integer({ minimum: 0, maximum: 65536 }),
  },
  exact,
)
export const CapabilityUsageSchema = Type.Array(
  Type.Object(
    {
      actorId: Type.String({ minLength: 1, maxLength: 128 }),
      role: Type.Union([Type.Literal('main'), Type.Literal('agent'), Type.Literal('data'), Type.Literal('browser')]),
      skills: Type.Array(SkillUsagePinSchema, { maxItems: 128 }),
      tools: Type.Array(ToolCapabilityPinSchema, { maxItems: 64 }),
    },
    exact,
  ),
)
export type CapabilityPin = Static<typeof CapabilityPinSchema>

/** Stable identity shared by withdrawn, retired and persisted capability pins. */
export const capabilityPinKey = (pin: CapabilityPin): string => JSON.stringify([pin.name, pin.version, pin.hash])
export type SkillSummary = Static<typeof SkillSummarySchema>
export type CapabilityState = Static<typeof CapabilityStateSchema>
export type CapabilityUsage = Static<typeof CapabilityUsageSchema>
