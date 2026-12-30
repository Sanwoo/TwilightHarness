import { Type, type Static } from 'typebox'
import { Value } from 'typebox/value'
import { PtcSettingsInputSchema } from '../capabilities/ptc-config.js'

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
export const automaticToolBatchLimit = 10

export const executionSettingsLimits = {
  maxActiveSubagents: { minimum: 1, maximum: 64, defaultValue: 64 },
  maxDepth: { minimum: 0, maximum: 5, defaultValue: 2 },
} as const

export const ExecutionSettingsSchema = Type.Object(
  {
    maxActiveSubagents: Type.Integer({ minimum: executionSettingsLimits.maxActiveSubagents.minimum, maximum: executionSettingsLimits.maxActiveSubagents.maximum }),
    maxDepth: Type.Integer({ minimum: executionSettingsLimits.maxDepth.minimum, maximum: executionSettingsLimits.maxDepth.maximum }),
    permissionPreset: Type.Optional(PermissionPresetSchema),
    approvalPolicy: Type.Optional(ApprovalPolicySchema),
    ptc: Type.Optional(PtcSettingsInputSchema),
    browserEnabled: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
)
export type ExecutionSettings = Static<typeof ExecutionSettingsSchema>
export const isValidExecutionSettings = (value: unknown): value is ExecutionSettings => Value.Check(ExecutionSettingsSchema, value)
/** Legacy subagent limits are no longer user-configurable; normalization always applies the fixed OpenCode-aligned defaults. */
export const normalizeExecutionSettings = (value: unknown): ExecutionSettings => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid execution settings')
  const rest = { ...(value as Record<string, unknown>) }
  delete rest.maxParallelToolCalls
  delete rest.allowParallelInProgress
  delete rest.userQuestions
  delete rest.maxActiveSubagents
  delete rest.maxDepth
  const defaults = defaultExecutionSettings()
  const normalized: Record<string, unknown> = {
    ...rest,
    maxActiveSubagents: defaults.maxActiveSubagents,
    maxDepth: defaults.maxDepth,
  }
  if (!Value.Check(ExecutionSettingsSchema, normalized)) throw new Error('Invalid execution settings')
  return normalized
}
export const defaultExecutionSettings = (): ExecutionSettings => ({
  maxActiveSubagents: executionSettingsLimits.maxActiveSubagents.defaultValue,
  maxDepth: executionSettingsLimits.maxDepth.defaultValue,
})
export const ExecutionSettingsStateSchema = Type.Object(
  { revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }), settings: ExecutionSettingsSchema },
  { additionalProperties: false },
)
export type ExecutionSettingsState = Static<typeof ExecutionSettingsStateSchema>
