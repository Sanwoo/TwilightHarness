/**
 * Module: platform/sandbox/windows-acl-runner
 * Responsibility: thin Windows restricted-process runner over @deepseek-ai/dsh-sandbox-windows-acl.
 * Boundary: token/grant mechanics belong to the package; this adapter preserves Twilight's private temp, standing reuse and control channel.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { createServer, Socket } from 'node:net'
import { join } from 'node:path'
import { AclSandbox, AclWriteGrant, workspaceWriteSid } from '@deepseek-ai/dsh-sandbox-windows-acl'

const RUNNER_SIGNATURE = 'windows-acl-run'
const RUNNER_FAILURE_EXIT = 127
class RunnerFailure extends Error {}

interface ParsedArgs {
  workspace: string
  temp: string
  mode: 'read-only' | 'workspace-write'
  writeSid: string | undefined
  command: string
  args: string[]
}

const fail = (detail: string): never => {
  process.stderr.write(`${RUNNER_SIGNATURE}: ${detail}\n`)
  throw new RunnerFailure(detail)
}

const parseArgs = (raw: string[]): ParsedArgs => {
  let workspace: string | undefined
  let temp: string | undefined
  let mode: string | undefined
  let writeSid: string | undefined
  let index = 0
  for (; index < raw.length; index += 1) {
    const token = raw[index]
    if (token === '--') {
      index += 1
      break
    }
    index += 1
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
  return { workspace: workspace!, temp: temp!, mode: mode as 'read-only' | 'workspace-write', writeSid, command: command!, args: argv.slice(1) }
}

const requireDirectory = (label: string, path: string): void => {
  if (!existsSync(path) || !statSync(path).isDirectory()) fail(`${label} is not an existing directory: ${path}`)
}

const connectParentControl = (): Socket | undefined => {
  if (process.env['TWILIGHT_PROCESS_CONTROL'] !== 'pipe') return undefined
  try {
    return new Socket({ fd: 7, readable: true, writable: true })
  } catch (error: unknown) {
    fail(`control channel unavailable: ${error instanceof Error ? error.message : String(error)}`)
  }
}

const bridgeControl = async (parent: Socket): Promise<{ close: () => void }> => {
  const pipe = `\\\\.\\pipe\\twilight-acl-${process.pid}-${randomUUID()}`
  const server = createServer((child) => {
    child.on('error', () => {})
    parent.on('error', () => {})
    child.pipe(parent)
    parent.pipe(child)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(pipe, () => resolve())
  })
  process.env['TWILIGHT_PROCESS_CONTROL_PIPE'] = pipe
  return {
    close: () => {
      delete process.env['TWILIGHT_PROCESS_CONTROL_PIPE']
      server.close()
      parent.destroy()
    },
  }
}

const preparePrivateTemp = (parsed: ParsedArgs, seamManaged: boolean): string | null => {
  if (parsed.mode !== 'workspace-write') return null
  if (seamManaged) return parsed.temp
  return mkdtempSync(join(parsed.temp, 'dsh-'))
}

const rewriteTempEnvironment = (directory: string): void => {
  process.env['TMP'] = directory
  process.env['TEMP'] = directory
}

interface RunnerResources {
  grant?: AclWriteGrant | undefined
  sandbox?: AclSandbox | undefined
  initialized: boolean
}

const createRunnerSandbox = async (parsed: ParsedArgs, seamManaged: boolean, privateTemp: string | null, resources: RunnerResources): Promise<AclSandbox> => {
  if (parsed.mode === 'workspace-write') {
    const sid = parsed.writeSid ?? workspaceWriteSid(parsed.workspace)
    process.env['TMP'] = privateTemp!
    process.env['TEMP'] = privateTemp!
    if (!seamManaged) {
      resources.grant = AclWriteGrant.create(sid)
      resources.grant.add(parsed.workspace, true)
      resources.grant.add(privateTemp!, false)
    }
    const sandbox = new AclSandbox({ writableDirs: [parsed.workspace], tempDir: privateTemp, writeSid: sid, mode: 'workspace-write', manageDacls: false })
    await sandbox.init()
    resources.initialized = true
    rewriteTempEnvironment(privateTemp!)
    return sandbox
  }
  const sandbox = new AclSandbox({ writableDirs: [], tempDir: null, mode: 'read-only' })
  await sandbox.init()
  resources.initialized = true
  return sandbox
}

const cleanupRunner = (parsed: ParsedArgs, seamManaged: boolean, privateTemp: string | null, resources: RunnerResources, control?: { close: () => void }): void => {
  const report = (error: unknown): void => {
    process.stderr.write(`${RUNNER_SIGNATURE}: cleanup: ${error instanceof Error ? error.message : String(error)}\n`)
  }
  if (resources.initialized) {
    try {
      resources.sandbox?.dispose()
    } catch (error: unknown) {
      report(error)
    }
  }
  if (resources.grant !== undefined) {
    try {
      resources.grant.dispose()
    } catch (error: unknown) {
      report(error)
    }
  }
  if (privateTemp !== null && !seamManaged) rmSync(privateTemp, { recursive: true, force: true })
  control?.close()
}

const run = async (): Promise<number> => {
  const parsed = parseArgs(process.argv.slice(2))
  requireDirectory('--workspace', parsed.workspace)
  requireDirectory('--temp', parsed.temp)
  const seamManaged = parsed.writeSid !== undefined
  if (seamManaged && parsed.mode === 'workspace-write' && parsed.writeSid !== workspaceWriteSid(parsed.workspace)) fail('--write-sid does not match --workspace')
  const controlParent = connectParentControl()
  const control = controlParent ? await bridgeControl(controlParent) : undefined
  const privateTemp = preparePrivateTemp(parsed, seamManaged)
  const resources: RunnerResources = { initialized: false }
  try {
    resources.sandbox = await createRunnerSandbox(parsed, seamManaged, privateTemp, resources)
    const child = resources.sandbox.spawn({ command: parsed.command, args: parsed.args, stdio: 'inherit' })
    return (await child.wait()).exitCode
  } finally {
    cleanupRunner(parsed, seamManaged, privateTemp, resources, control)
  }
}

run().then(
  (exitCode) => {
    process.exitCode = exitCode
  },
  (error: unknown) => {
    if (!(error instanceof RunnerFailure)) process.stderr.write(`${RUNNER_SIGNATURE}: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = RUNNER_FAILURE_EXIT
  },
)
