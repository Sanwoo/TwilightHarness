import { Type, type Static } from 'typebox'
import { Value } from 'typebox/value'
import { PtcSettingsInputSchema } from '../capabilities/ptc-config.js'
import { exact, PositiveRevision } from '../common/identity.js'

export const ApprovalPolicySchema = Type.Enum(['ask', 'never'])
export type ApprovalPolicy = Static<typeof ApprovalPolicySchema>
export const PermissionPresetSchema = Type.Enum(['read-only', 'workspace-write', 'danger-full-access'])
export type PermissionPreset = Static<typeof PermissionPresetSchema>
/** DSH bundles declare policy intent; OS enforcement belongs to the executor. */
export const permissionPresets = {
  'read-only': { sandbox: 'read-only', approval: 'ask' },
  'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
  'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
} as const satisfies Record<PermissionPreset, { sandbox: PermissionPreset; approval: ApprovalPolicy }>
export const QuestionTimeoutSchema = Type.Union([Type.Literal(-1), Type.Integer({ minimum: 1, maximum: 2_147_483 })])
export const UserQuestionConfigSchema = Type.Object({ mode: Type.Enum(['legacy', 'timed']), timeout: Type.Optional(QuestionTimeoutSchema) }, exact)
export type UserQuestionConfig = Static<typeof UserQuestionConfigSchema>
export const defaultUserQuestionTimeoutSeconds = 120
export const automaticToolBatchLimit = 10

export const ExecutionSettingsSchema = Type.Object(
  {
    maxActiveSubagents: PositiveRevision,
    maxDepth: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    allowParallelInProgress: Type.Optional(Type.Boolean()),
    userQuestions: Type.Optional(UserQuestionConfigSchema),
    permissionPreset: Type.Optional(PermissionPresetSchema),
    approvalPolicy: Type.Optional(ApprovalPolicySchema),
    ptc: Type.Optional(PtcSettingsInputSchema),
    browserEnabled: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
)
export type ExecutionSettings = Static<typeof ExecutionSettingsSchema>
export const isValidExecutionSettings = (value: unknown): value is ExecutionSettings => Value.Check(ExecutionSettingsSchema, value)
/** Validate persisted/IPC settings after dropping removed legacy fields and filling omitted required defaults. */
export const normalizeExecutionSettings = (value: unknown): ExecutionSettings => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid execution settings')
  const rest = { ...(value as Record<string, unknown>) }
  delete rest.maxParallelToolCalls
  const defaults = defaultExecutionSettings()
  const normalized = {
    ...('maxActiveSubagents' in rest ? {} : { maxActiveSubagents: defaults.maxActiveSubagents }),
    ...('maxDepth' in rest ? {} : { maxDepth: defaults.maxDepth }),
    ...rest,
  }
  if (!Value.Check(ExecutionSettingsSchema, normalized)) throw new Error('Invalid execution settings')
  return normalized
}
export const defaultExecutionSettings = (): ExecutionSettings => ({ maxActiveSubagents: 8, maxDepth: 1, allowParallelInProgress: true })
export const ExecutionSettingsStateSchema = Type.Object(
  { revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }), settings: ExecutionSettingsSchema },
  { additionalProperties: false },
)
export type ExecutionSettingsState = Static<typeof ExecutionSettingsStateSchema>
