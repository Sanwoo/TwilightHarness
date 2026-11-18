import { Type, type Static } from 'typebox'
import { Value } from 'typebox/value'

const exact = { additionalProperties: false }
const integer = (minimum: number, maximum: number): ReturnType<typeof Type.Integer> & { minimum: number; maximum: number } => Object.assign(Type.Integer(), { minimum, maximum })
export const PtcSettingsSchema = Type.Object(
  {
    executionMode: Type.Enum(['per-call', 'persistent-in-memory', 'vm-script']),
    scriptPersistence: Type.Boolean(),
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
export const defaultPtcSettings = (): PtcSettings => ({
  executionMode: 'per-call',
  scriptPersistence: false,
  timeoutMs: 120000,
  maxTimeoutMs: 600000,
  maxOutputBytes: 131072,
  maxMessageBytes: 1048576,
  maxPendingCalls: 128,
  maxOldGenerationSizeMb: 512,
})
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
export const ptcMode = (settings: PtcSettings): { programFormat: 'function-body' | 'repl' | 'script'; retainsState: boolean } => ({
  programFormat: settings.executionMode === 'per-call' ? 'function-body' : settings.executionMode === 'vm-script' ? 'script' : 'repl',
  retainsState: settings.executionMode === 'persistent-in-memory' || (settings.executionMode === 'vm-script' && settings.scriptPersistence),
})
export const ptcInstructions = (settings: PtcSettings): string => {
  const mode = ptcMode(settings)
  return [
    `programFormat=${mode.programFormat}; retainsState=${mode.retainsState}. Erasable TypeScript only; enum and namespaces are unsupported.`,
    mode.programFormat === 'function-body'
      ? 'Write the body of a strict async function. Top-level await and return work. The final expression is not returned automatically.'
      : `Write ${mode.programFormat === 'repl' ? 'Node REPL' : 'VM Script'} statements. Top-level await works; top-level return is invalid. The final expression is awaited and becomes the result. Parenthesize object expressions. Redeclaring let/const/class fails.`,
    'Static import/export are invalid; use await import(...). Call only the supplied snapshot with await tools.name(args). Tool failures throw ToolCallError with code and toolName. Print with console.log or return a lossless JSON value; other intermediate values are hidden. Image content references from inner tools are attached automatically.',
    'Await all tool calls and subprocess work. Completed evaluations cannot call tools from background callbacks. Each evaluation resets cwd. process.env starts empty. Native file/network/process access follows the actual B12 sandbox: host files may be readable and network is not isolated.',
    mode.retainsState
      ? 'Variables live only in this actor process. Restart, restore, disposal, cancellation, timeout, overflow and permission/configuration changes clear them. Recreate missing variables. Exceptions can preserve earlier mutations. One-time escalation uses an isolated temporary environment.'
      : 'Every call uses a fresh process and retains no variables.',
    mode.programFormat === 'script'
      ? 'Await lowering hoists top-level declarations: lowered const/let/class are mutable and lose temporal dead zones. Native lexical initializer failures can reserve a name. Imported and binding values may belong to another realm; use Array.isArray. Uncaught asynchronous exceptions terminate the process.'
      : '',
    `The elapsed deadline includes setup, nested tools and approval waits: default ${settings.timeoutMs}ms, maximum ${settings.maxTimeoutMs}ms. Earlier external effects are never rolled back or automatically replayed.`,
  ]
    .filter(Boolean)
    .join(' ')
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
