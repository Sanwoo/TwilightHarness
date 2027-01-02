import { Type, type Static } from 'typebox'
import { PermissionPresetSchema } from '../tasks/execution-settings.js'
import { NetworkAllowlistSchema } from '../tasks/network-policy.js'
import type { IpcMethod, IpcMethodsBridge } from '../common/ipc-contract.js'
import { exact, LocalId, Revision } from '../common/identity.js'
import { ScopeInput } from '../common/ipc-contract.js'

const path = Type.String({ minLength: 1, maxLength: 32768 })
export const ProcessPolicySchema = Type.Object(
  {
    mode: PermissionPresetSchema,
    workspaceRoot: path,
    additionalWritableRoots: Type.Array(path, { maxItems: 16 }),
    networkAllowlist: Type.Optional(NetworkAllowlistSchema),
    readDenyPaths: Type.Optional(Type.Array(path, { maxItems: 64 })),
    readAllowPaths: Type.Optional(Type.Array(path, { maxItems: 16 })),
  },
  exact,
)
export type ProcessPolicy = Static<typeof ProcessPolicySchema>
export const ProcessLaunchSchema = Type.Object(
  {
    executable: path,
    args: Type.Array(Type.String({ maxLength: 65536 }), { maxItems: 128 }),
    cwd: path,
    policy: ProcessPolicySchema,
    timeoutMs: Type.Integer({ minimum: 1, maximum: 300000 }),
    pty: Type.Boolean(),
    input: Type.Optional(Type.String({ maxLength: 32768 })),
  },
  exact,
)
export type ProcessLaunch = Static<typeof ProcessLaunchSchema>
export const ProcessOutputSchema = Type.Object(
  {
    cursor: Revision,
    truncated: Type.Boolean(),
    chunks: Type.Array(Type.Object({ sequence: Revision, stream: Type.Enum(['stdout', 'stderr', 'terminal']), text: Type.String({ maxLength: 8192 }) }, exact), { maxItems: 256 }),
  },
  exact,
)
export type ProcessOutput = Static<typeof ProcessOutputSchema>
export const ProcessResultSchema = Type.Object(
  {
    id: LocalId,
    pid: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
    status: Type.Enum(['completed', 'failed', 'cancelled', 'sandbox-unavailable', 'runner-failed', 'policy-denied']),
    runner: Type.Enum(['sandbox-runtime', 'seatbelt', 'bwrap', 'landlock', 'windows-acl', 'unrestricted', 'unavailable']),
    enforcement: Type.Enum(['full', 'partial', 'none']),
    exitCode: Type.Union([Type.Integer(), Type.Null()]),
    signal: Type.Union([Type.String({ maxLength: 64 }), Type.Null()]),
    error: Type.Union([Type.Object({ code: Type.String({ maxLength: 100 }), message: Type.String({ maxLength: 2000 }) }, exact), Type.Null()]),
    cancellationReason: Type.Union([Type.String({ maxLength: 300 }), Type.Null()]),
    stdout: Type.String({ maxLength: 131072 }),
    stderr: Type.String({ maxLength: 131072 }),
    truncated: Type.Boolean(),
  },
  exact,
)
export type ProcessResult = Static<typeof ProcessResultSchema>
const shell = Type.Object(
  {
    command: Type.String({ minLength: 1, maxLength: 16000 }),
    cwd: Type.Optional(path),
    timeout_ms: Type.Optional(Type.Integer({ minimum: 1, maximum: 300000 })),
    pty: Type.Optional(Type.Boolean()),
    input: Type.Optional(Type.String({ maxLength: 32768 })),
    background: Type.Optional(Type.Boolean()),
    delivery: Type.Optional(Type.Enum(['wakeup', 'quiet'])),
  },
  exact,
)
export const shellToolSchemas = { bash: shell, pwsh: shell }
export type ShellInput = Static<typeof shell>
export type ShellName = keyof typeof shellToolSchemas
export const SandboxSupportSchema = Type.Object(
  {
    platform: Type.String(),
    arch: Type.String(),
    runner: ProcessResultSchema.properties.runner,
    enforcement: ProcessResultSchema.properties.enforcement,
    available: Type.Boolean(),
    missing: Type.Array(Type.String({ maxLength: 500 }), { maxItems: 16 }),
    shells: Type.Object({ bash: Type.Boolean(), pwsh: Type.Boolean(), pty: Type.Boolean() }, exact),
    boundary: Type.String({ maxLength: 2000 }),
  },
  exact,
)
export type SandboxSupport = Static<typeof SandboxSupportSchema>
export const ProcessReadInput = Type.Object({ ...ScopeInput.properties, projectId: LocalId, taskId: LocalId, taskVersion: Revision, toolId: LocalId, cursor: Revision }, exact)
export type ProcessRead = Static<typeof ProcessReadInput>
export const WindowsSandboxSetupStatusSchema = Type.Object(
  {
    required: Type.Boolean(),
    installed: Type.Boolean(),
    versionMatches: Type.Boolean(),
    message: Type.String({ maxLength: 300 }),
    operationResult: Type.Optional(Type.Enum(['success', 'cancelled', 'failed'])),
  },
  exact,
)
export type WindowsSandboxSetupStatus = Static<typeof WindowsSandboxSetupStatusSchema>
export const processChannels = {
  support: 'harness:process:support',
  read: 'harness:process:read',
  windowsSandboxSetup: 'harness:process:windows-sandbox-setup',
  installWindowsSandbox: 'harness:process:windows-sandbox-install',
  uninstallWindowsSandbox: 'harness:process:windows-sandbox-uninstall',
} as const
export type ProcessBridge = IpcMethodsBridge<typeof processMethods>

const noInput = Type.Object({}, exact)

export const processMethods = {
  getSandboxSupport: { channel: processChannels.support, input: noInput, output: SandboxSupportSchema, noInput: true },
  getProcessOutput: { channel: processChannels.read, input: ProcessReadInput, output: Type.Union([ProcessOutputSchema, Type.Null()]) },
  getWindowsSandboxSetup: { channel: processChannels.windowsSandboxSetup, input: noInput, output: WindowsSandboxSetupStatusSchema, noInput: true },
  installWindowsSandbox: { channel: processChannels.installWindowsSandbox, input: noInput, output: WindowsSandboxSetupStatusSchema, noInput: true },
  uninstallWindowsSandbox: { channel: processChannels.uninstallWindowsSandbox, input: noInput, output: WindowsSandboxSetupStatusSchema, noInput: true },
} as const satisfies Record<string, IpcMethod>
