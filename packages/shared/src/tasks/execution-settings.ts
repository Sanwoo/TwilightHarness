import { Type, type Static } from 'typebox'
import { Value } from 'typebox/value'
import { PtcSettingsSchema } from '../capabilities/ptc-config.js'

const exact = { additionalProperties: false }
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

export const ExecutionSettingsSchema = Type.Object(
  {
    maxActiveSubagents: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    maxDepth: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    maxParallelToolCalls: Type.Optional(Object.assign(Type.Integer(), { minimum: 1, maximum: 32 })),
    allowParallelInProgress: Type.Optional(Type.Boolean()),
    userQuestions: Type.Optional(UserQuestionConfigSchema),
    permissionPreset: Type.Optional(PermissionPresetSchema),
    approvalPolicy: Type.Optional(ApprovalPolicySchema),
    ptc: Type.Optional(PtcSettingsSchema),
    browserEnabled: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
)
export type ExecutionSettings = Static<typeof ExecutionSettingsSchema>
export const isValidExecutionSettings = (value: unknown): value is ExecutionSettings => Value.Check(ExecutionSettingsSchema, value)
export const defaultExecutionSettings = (): ExecutionSettings => ({ maxActiveSubagents: 8, maxDepth: 1, allowParallelInProgress: true })
export const ExecutionSettingsStateSchema = Type.Object(
  { revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }), settings: ExecutionSettingsSchema },
  { additionalProperties: false },
)
export type ExecutionSettingsState = Static<typeof ExecutionSettingsStateSchema>
