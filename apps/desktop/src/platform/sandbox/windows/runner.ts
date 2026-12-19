// Adapted from DeepSeek Harness f3803c96974ad4a94195fb97e5c637e9c2a3afe3 (MIT); see LICENSE.
const SUBPROCESS_CONTROL_ENV = 'TWILIGHT_PROCESS_CONTROL'
const SUBPROCESS_CONTROL_FD = 7
import { closeSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { win32 } from './ffi.ts'
import { AclSandbox, assertTempRootOutsideWorkspace } from './index.ts'
import { tempWriteSid, workspaceWriteSid } from './workspace-sid.ts'
const RUNNER_SIGNATURE = 'windows-acl-run'
const RUNNER_FAILURE_EXIT = 127
class RunnerFailure extends Error {}
const fail: (detail: string) => never = (detail) => {
  process.stderr.write(`${RUNNER_SIGNATURE}: ${detail}\n`)
  throw new RunnerFailure(detail)
}
interface ParsedArgs {
  workspace: string
  temp: string
  mode: 'read-only' | 'workspace-write'
  writeSid: string | undefined
  tempWriteSid: string | undefined
  command: string
  args: string[]
}
interface RunnerWorkspace {
  writeSid: string | undefined
  tempWriteSid: string | undefined
  privateTempDir: string | null
  ownedTempDir: string | undefined
}
const parseArgs = (raw: string[]): ParsedArgs => {
  let workspace: string | undefined
  let temp: string | undefined
  let mode: string | undefined
  let writeSid: string | undefined
  let parsedTempWriteSid: string | undefined
  let index = 0
  for (; index < raw.length; index++) {
    const token = raw[index]
    if (token === '--') {
      index++
      break
    }
    index++
    const value = raw[index]
    if (value === undefined) fail(`missing value after ${token}`)
    switch (token) {
      case '--workspace':
        workspace = value
        break
      case '--temp':
        temp = value
        break
      case '--mode':
        mode = value
        break
      case '--write-sid':
        writeSid = value
        break
      case '--temp-write-sid':
        parsedTempWriteSid = value
        break
      default:
        fail(`unknown argument: ${token}`)
    }
  }
  if (workspace === undefined) fail('missing --workspace')
  if (temp === undefined) fail('missing --temp')
  if (mode !== 'read-only' && mode !== 'workspace-write') fail(`unknown mode: ${String(mode)}`)
  const argv = raw.slice(index)
  const command = argv[0]
  if (command === undefined) fail('missing command after --')
  return { workspace, temp, mode, writeSid, tempWriteSid: parsedTempWriteSid, command, args: argv.slice(1) }
}
const requireDirectory = (label: string, path: string): void => {
  if (!existsSync(path) || !statSync(path).isDirectory()) {
    fail(`${label} is not an existing directory: ${path}`)
  }
}
const validateRunnerArguments = (parsed: ParsedArgs): boolean => {
  const seamManaged = parsed.writeSid !== undefined || parsed.tempWriteSid !== undefined
  if (parsed.mode === 'read-only' && seamManaged) {
    fail('read-only does not accept --write-sid or --temp-write-sid')
  }
  if (parsed.mode === 'workspace-write' && (parsed.writeSid === undefined) !== (parsed.tempWriteSid === undefined)) {
    fail('workspace-write requires --write-sid and --temp-write-sid together')
  }
  if (parsed.mode === 'workspace-write') {
    assertTempRootOutsideWorkspace(parsed.workspace, parsed.temp)
  }
  return seamManaged
}
const prepareRunnerWorkspace = (parsed: ParsedArgs, seamManaged: boolean, workspace: RunnerWorkspace): void => {
  if (parsed.mode !== 'workspace-write') return
  workspace.writeSid = workspaceWriteSid(parsed.workspace)
  if (seamManaged) {
    if (parsed.writeSid !== workspace.writeSid) fail('--write-sid does not match --workspace')
    workspace.privateTempDir = parsed.temp
    workspace.tempWriteSid = tempWriteSid(workspace.privateTempDir)
    if (parsed.tempWriteSid !== workspace.tempWriteSid) fail('--temp-write-sid does not match --temp')
  } else {
    workspace.ownedTempDir = mkdtempSync(join(parsed.temp, 'dsh-'))
    workspace.privateTempDir = workspace.ownedTempDir
    workspace.tempWriteSid = tempWriteSid(workspace.privateTempDir)
  }
}
const createRunnerSandbox = (parsed: ParsedArgs, seamManaged: boolean, workspace: RunnerWorkspace): AclSandbox =>
  new AclSandbox({
    writableDirs: parsed.mode === 'workspace-write' ? [parsed.workspace] : [],
    tempDir: workspace.privateTempDir,
    mode: parsed.mode,
    ...(workspace.writeSid === undefined ? {} : { writeSid: workspace.writeSid }),
    ...(workspace.tempWriteSid === undefined ? {} : { tempWriteSid: workspace.tempWriteSid }),
    manageDacls: !seamManaged,
  })
const configurePrivateTempEnvironment = (api: Awaited<ReturnType<typeof win32>>, directory: string | null): void => {
  if (directory === null) return
  if (api.setEnvironmentVariableW('TMP', directory) === 0) {
    fail(`SetEnvironmentVariableW TMP failed (Win32 ${api.getLastError()})`)
  }
  if (api.setEnvironmentVariableW('TEMP', directory) === 0) {
    fail(`SetEnvironmentVariableW TEMP failed (Win32 ${api.getLastError()})`)
  }
}
const runRunnerChild = async (sandbox: AclSandbox, parsed: ParsedArgs): Promise<number> => {
  const child = sandbox.spawn({
    command: parsed.command,
    args: parsed.args,
    stdio: 'inherit',
    ...(process.env[SUBPROCESS_CONTROL_ENV] === 'pipe' ? { controlFileDescriptor: SUBPROCESS_CONTROL_FD } : {}),
  })
  if (process.env[SUBPROCESS_CONTROL_ENV] === 'pipe') closeSync(SUBPROCESS_CONTROL_FD)
  const result = await child.wait()
  return result.exitCode
}
const writeCleanupFailure = (error: unknown): void => {
  process.stderr.write(`${RUNNER_SIGNATURE}: cleanup: ${error instanceof Error ? error.message : String(error)}\n`)
}
const cleanupRunnerResources = (initialized: boolean, sandbox: AclSandbox | undefined, workspace: RunnerWorkspace): void => {
  // Cleanup failures must not mask the child's exit code: report and keep going.
  if (initialized) {
    try {
      sandbox?.dispose()
    } catch (error) {
      writeCleanupFailure(error)
    }
  }
  if (workspace.ownedTempDir !== undefined) {
    try {
      rmSync(workspace.ownedTempDir, { recursive: true, force: true })
    } catch (error) {
      writeCleanupFailure(error)
    }
  }
}
const main = async (): Promise<number> => {
  const parsed = parseArgs(process.argv.slice(2))
  // Both directories are validated in both modes: a provider bug that passes
  // a bogus root must fail loudly at the runner boundary, never mid-child.
  requireDirectory('--workspace', parsed.workspace)
  requireDirectory('--temp', parsed.temp)
  const seamManaged = validateRunnerArguments(parsed)
  const api = await win32()
  // Ignore this process's own CTRL+C: the confined child (same console) keeps
  // handling its own; the runner must survive to revoke grants and mirror the
  // child's exit code.
  if (api.setConsoleCtrlHandler(null, 1) === 0) {
    fail(`SetConsoleCtrlHandler failed (Win32 ${api.getLastError()})`)
  }
  const workspace: RunnerWorkspace = { writeSid: undefined, tempWriteSid: undefined, privateTempDir: null, ownedTempDir: undefined }
  let sandbox: AclSandbox | undefined
  let initialized = false
  try {
    prepareRunnerWorkspace(parsed, seamManaged, workspace)
    sandbox = createRunnerSandbox(parsed, seamManaged, workspace)
    await sandbox.init()
    initialized = true
    configurePrivateTempEnvironment(api, workspace.privateTempDir)
    return await runRunnerChild(sandbox, parsed)
  } finally {
    cleanupRunnerResources(initialized, sandbox, workspace)
  }
}
main().then(
  (exitCode) => {
    // Preserve the upstream full-width Windows exit-code contract, including NTSTATUS values.
    process.exitCode = exitCode
  },
  (error: unknown) => {
    if (!(error instanceof RunnerFailure)) {
      process.stderr.write(`${RUNNER_SIGNATURE}: ${error instanceof Error ? error.message : String(error)}\n`)
    }
    process.exitCode = RUNNER_FAILURE_EXIT
  },
)
