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

export const subagentDeploymentLimits = { maxActiveSubagents: 64, maxDepth: 2 } as const

export const ExecutionSettingsSchema = Type.Object(
  {
    permissionPreset: Type.Optional(PermissionPresetSchema),
    approvalPolicy: Type.Optional(ApprovalPolicySchema),
    ptc: Type.Optional(PtcSettingsInputSchema),
    browserEnabled: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
)
export type ExecutionSettings = Static<typeof ExecutionSettingsSchema>
export const isValidExecutionSettings = (value: unknown): value is ExecutionSettings => Value.Check(ExecutionSettingsSchema, value)
export const defaultExecutionSettings = (): ExecutionSettings => ({})
/** Parse against the exact current schema without rewriting stored settings. */
export const parseExecutionSettings = (value: unknown): ExecutionSettings => {
  if (!isValidExecutionSettings(value)) throw new Error('Invalid execution settings')
  return value
}
export const ExecutionSettingsStateSchema = Type.Object(
  { revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }), settings: ExecutionSettingsSchema },
  { additionalProperties: false },
)
export type ExecutionSettingsState = Static<typeof ExecutionSettingsStateSchema>
