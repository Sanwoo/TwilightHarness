import { Type, type Static } from 'typebox'
import { Value } from 'typebox/value'
import { exact } from '../common/identity.js'

const integer = (minimum: number, maximum: number): ReturnType<typeof Type.Integer> & { minimum: number; maximum: number } => Object.assign(Type.Integer(), { minimum, maximum })
const executionMode = Type.Enum(['per-call', 'persistent-in-memory', 'vm-script'])
const scriptPersistence = Type.Boolean()
/** Deployment-owned PTC runtime limits; host/eval/broker always receive these resolved values. */
export const ptcDeploymentLimits = {
  timeoutMs: 120000,
  maxTimeoutMs: 600000,
  maxOutputBytes: 131072,
  maxMessageBytes: 1048576,
  maxPendingCalls: 128,
  maxOldGenerationSizeMb: 512,
} as const satisfies Pick<PtcSettingsBase, 'timeoutMs' | 'maxTimeoutMs' | 'maxOutputBytes' | 'maxMessageBytes' | 'maxPendingCalls' | 'maxOldGenerationSizeMb'>

type PtcSettingsBase = {
  executionMode: 'per-call' | 'persistent-in-memory' | 'vm-script'
  scriptPersistence: boolean
  timeoutMs: number
  maxTimeoutMs: number
  maxOutputBytes: number
  maxMessageBytes: number
  maxPendingCalls: number
  maxOldGenerationSizeMb: number
}
export const PtcSettingsSchema = Type.Object(
  {
    executionMode,
    scriptPersistence,
    timeoutMs: integer(1, 2_147_483_647),
    maxTimeoutMs: integer(1, 2_147_483_647),
    // B07's bounded result and the B12 control transport impose lower deployment caps than DSH's standalone defaults.
    maxOutputBytes: integer(1024, 524288),
    maxMessageBytes: integer(65536, 4194304),
    maxPendingCalls: integer(1, 128),
    maxOldGenerationSizeMb: integer(16, 4096),
  },
  exact,
)
export type PtcSettings = Static<typeof PtcSettingsSchema>
/** User-facing PTC controls; all other limits are deployment-owned. */
export const PtcUserSettingsSchema = Type.Object({ executionMode, scriptPersistence }, exact)
export type PtcUserSettings = Static<typeof PtcUserSettingsSchema>
/** Canonical schema and legacy full objects stay readable across persisted profiles and plugin slots. */
export const PtcSettingsInputSchema = Type.Union([PtcUserSettingsSchema, PtcSettingsSchema])
export type PtcSettingsInput = Static<typeof PtcSettingsInputSchema>
export const defaultPtcSettings = (): PtcSettings => ({
  executionMode: 'per-call',
  scriptPersistence: false,
  ...ptcDeploymentLimits,
})
export const defaultPtcUserSettings = (): PtcUserSettings => ({ executionMode: 'per-call', scriptPersistence: false })
export const ptcUserSettings = (settings: PtcSettingsInput | undefined): PtcUserSettings =>
  settings ? { executionMode: settings.executionMode, scriptPersistence: settings.scriptPersistence } : defaultPtcUserSettings()
/** Resolve user controls with deployment-owned limits; legacy limit values stay readable but never override the deployment. */
export const resolvePtcSettings = (settings: PtcSettingsInput | undefined): PtcSettings => ({ ...defaultPtcSettings(), ...ptcUserSettings(settings) })
export const isValidPtcSettingsInput = (value: unknown): value is PtcSettingsInput => Value.Check(PtcSettingsInputSchema, value)
export const validatePtcSettings = (settings: PtcSettings): void => {
  const issue = ptcSettingsIssues(settings)[0]
  if (issue) throw new Error(ptcIssueMessages[issue.code])
}
export const isValidPtcSettings = (settings: PtcSettings): boolean => Value.Check(PtcSettingsSchema, settings) && ptcSettingsIssues(settings).length === 0

export type PtcSettingsIssue = { field: 'scriptPersistence'; code: 'script-mode' } | { field: 'timeoutMs'; code: 'timeout-limit' } | { field: 'maxMessageBytes'; code: 'message-envelope' }

const ptcIssueMessages = {
  'script-mode': 'scriptPersistence requires vm-script',
  'timeout-limit': 'timeoutMs exceeds maxTimeoutMs',
  'message-envelope': 'maxMessageBytes must cover maxOutputBytes plus 16384 envelope bytes',
} satisfies Record<PtcSettingsIssue['code'], string>

/** Cross-field constraints; individual field ranges remain defined by PtcSettingsSchema. */
export const ptcSettingsIssues = (settings: PtcSettings): PtcSettingsIssue[] => {
  const issues: PtcSettingsIssue[] = []
  if (settings.scriptPersistence && settings.executionMode !== 'vm-script') issues.push({ field: 'scriptPersistence', code: 'script-mode' })
  if (settings.timeoutMs > settings.maxTimeoutMs) issues.push({ field: 'timeoutMs', code: 'timeout-limit' })
  if (settings.maxOutputBytes + 16384 > settings.maxMessageBytes) issues.push({ field: 'maxMessageBytes', code: 'message-envelope' })
  return issues
}
export const ptcMode = (settings: Pick<PtcSettingsBase, 'executionMode' | 'scriptPersistence'>): { programFormat: 'function-body' | 'repl' | 'script'; retainsState: boolean } => ({
  programFormat: settings.executionMode === 'per-call' ? 'function-body' : settings.executionMode === 'vm-script' ? 'script' : 'repl',
  retainsState: settings.executionMode === 'persistent-in-memory' || (settings.executionMode === 'vm-script' && settings.scriptPersistence),
})
export const ptcInstructions = (settings: PtcSettings): string => {
  const mode = ptcMode(settings)
  return [
    `programFormat=${mode.programFormat}; retainsState=${mode.retainsState}. Runs TypeScript in an isolated QuickJS code-mode VM; erasable TypeScript only, enum and namespaces are unsupported.`,
    mode.programFormat === 'function-body'
      ? 'Write the body of an async function. Top-level await and return work. The final expression is not returned automatically.'
      : `Write ${mode.programFormat === 'repl' ? 'REPL' : 'Script'} statements. Top-level await works; top-level return is invalid. The final expression is awaited and becomes the result. Parenthesize object expressions.`,
    'Static import/export, require, process, timers and modules are unavailable. Call only the supplied snapshot with await tools.name(args); arguments and results are JSON. Tool failures throw Error with the host message. Use inspect(...values) or text(...) to append output, console.log also contributes logs, and return a lossless JSON value for the result; image content references from inner tools are attached automatically.',
    'Store JSON state synchronously with store(key, value) and read copies with load(key); return value undefined or call store(key, undefined) to delete a key. Each value is limited to 256 KiB of JSON and the total store to 1 MiB; exceeding either throws RangeError.',
    mode.retainsState
      ? 'JSON state lives only in this actor process. Live JS variables, objects, functions, closures, promises and timers never persist between calls. Restart, restore, disposal, cancellation, timeout, output overflow and permission or configuration changes clear stored JSON state; failed evaluations do not commit store writes. Recreate missing keys. One-time escalation uses an isolated temporary environment.'
      : 'Every call uses a fresh VM and retains no JSON state or variables.',
    `The elapsed deadline includes setup, nested tools and approval waits: default ${settings.timeoutMs}ms, maximum ${settings.maxTimeoutMs}ms. Earlier external effects are never rolled back or automatically replayed.`,
  ].join(' ')
}
export const RunCodeInputSchema = Type.Object(
  {
    code: Type.String({ minLength: 1, maxLength: 65536, description: ptcInstructions(defaultPtcSettings()) }),
    description: Type.String({ minLength: 1, maxLength: 200, description: 'Short description of what the program does.' }),
    timeoutMs: Type.Optional(integer(1, 2_147_483_647)),
    sandbox_permissions: Type.Optional(Type.Enum(['workspace-write', 'danger-full-access'])),
    justification: Type.Optional(Type.String({ minLength: 1, maxLength: 2000 })),
  },
  exact,
)
export type RunCodeInput = Static<typeof RunCodeInputSchema>
export const ptcToolParameters = (settings: PtcSettings = defaultPtcSettings()): typeof RunCodeInputSchema => ({
  ...RunCodeInputSchema,
  properties: { ...RunCodeInputSchema.properties, code: Type.String({ ...RunCodeInputSchema.properties.code, description: ptcInstructions(settings) }) },
})
