import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { test } from 'node:test'
import type { ProcessPolicy } from '@workspace/shared/capabilities'
import { ToolExecutionError } from '../src/execution/tools/tool-registry.ts'
import { appendWindowsSandboxEnvironment, buildSandboxInvocation, posixShellCommand, quotePosixShellArg, replaceWrapperTmpdir } from '../src/platform/sandbox/sandbox-command.ts'
import { createSandboxConfig, createSandboxWrapConfig, defaultWriteDenyPaths, sandboxSessionKey } from '../src/platform/sandbox/sandbox-policy.ts'
import { createSandbox } from '../src/platform/sandbox/sandbox.ts'
import { sensitiveReadPaths } from '../src/platform/sandbox/sensitive-paths.ts'
import { assertProcessInputSupported } from '../src/platform/process/process-launch.ts'
import { createProcessHandle, createProcessSession, type ProcessSessionInput } from '../src/platform/process/process-session.ts'

const policy = (overrides: Partial<ProcessPolicy> = {}): ProcessPolicy => ({
  mode: 'workspace-write',
  workspaceRoot: '/work',
  additionalWritableRoots: [],
  ...overrides,
})

test('sandbox config maps writes, read denies, default exceptions and network policy', (): void => {
  const workspace = createSandboxConfig({
    policy: policy({ additionalWritableRoots: ['/extra'], networkAllowlist: ['example.com', '*.npmjs.org'], readDenyPaths: ['/secret', '/profile'] }),
    sessionTempRoot: '/tmp/session-root',
    home: '/home/tester',
    platform: 'darwin',
  })
  const literals = (entries: readonly unknown[] | undefined): string[] => (entries ?? []).map((entry) => (typeof entry === 'string' ? entry : (entry as { path: string }).path))
  assert.deepEqual(literals(workspace.filesystem.allowWrite), ['/work', '/extra'])
  assert.ok(workspace.filesystem.allowWrite.every((entry) => typeof entry === 'object' && entry.literal === true))
  assert.equal(literals(workspace.filesystem.allowWrite).includes('/tmp/session-root'), false)
  assert.deepEqual(literals(workspace.filesystem.denyRead), ['/secret', '/profile'])
  assert.deepEqual(literals(workspace.filesystem.denyWrite), defaultWriteDenyPaths('/home/tester', 'darwin'))
  assert.ok(literals(workspace.filesystem.denyWrite).includes('/tmp/claude'))
  assert.ok(literals(workspace.filesystem.denyWrite).includes('/private/tmp/claude'))
  assert.ok(literals(workspace.filesystem.denyWrite).includes(join(resolve('/home/tester'), '.npm', '_logs')))
  assert.ok(literals(workspace.filesystem.denyWrite).includes(join(resolve('/home/tester'), '.claude', 'debug')))
  assert.deepEqual(workspace.network.allowedDomains, ['example.com', '*.npmjs.org'])
  assert.deepEqual(workspace.network.deniedDomains, [])
  assert.equal(workspace.network.strictAllowlist, true)
  assert.equal(workspace.network.allowLocalBinding, undefined)
  assert.equal(workspace.allowAppleEvents, false)
  assert.equal(workspace.enableWeakerNestedSandbox, false)
  assert.equal(workspace.enableWeakerNetworkIsolation, false)
  assert.equal(workspace.allowNestedUserNamespaces, false)
  assert.equal(workspace.allowPty, true)

  const readOnly = createSandboxConfig({ policy: policy({ mode: 'read-only' }), home: '/home/tester', platform: 'linux' })
  assert.deepEqual(readOnly.filesystem.allowWrite, [])
  assert.deepEqual(readOnly.network.allowedDomains, [])
  assert.equal(readOnly.allowPty, false)
  assert.equal(readOnly.windows, undefined)

  const windows = createSandboxConfig({ policy: policy(), sessionTempRoot: 'C:\\tmp\\session', home: 'C:\\Users\\tester', platform: 'win32', srtWinPath: 'C:\\srt\\srt-win.exe' })
  assert.deepEqual(literals(windows.filesystem.allowWrite), ['/work', 'C:\\tmp\\session'])
  assert.ok(windows.filesystem.denyWrite.every((entry) => !String(typeof entry === 'string' ? entry : entry.path).includes('/tmp/claude')))

  const windowsReadOnly = createSandboxConfig({
    policy: policy({ mode: 'read-only', workspaceRoot: 'C:\\work', additionalWritableRoots: ['D:\\extra'], readAllowPaths: ['C:\\runtime'] }),
    home: 'C:\\Users\\tester',
    platform: 'win32',
    srtWinPath: 'C:\\srt\\srt-win.exe',
  })
  assert.deepEqual(windowsReadOnly.filesystem.allowWrite, [])
  assert.deepEqual(literals(windowsReadOnly.filesystem.allowRead), ['C:\\runtime', 'C:\\work', 'D:\\extra'])

  const withReadAllow = createSandboxConfig({
    policy: policy({ readAllowPaths: ['/allow/a', '/allow/a'] }),
    sessionTempRoot: '/tmp/session-root',
    home: '/home/tester',
    platform: 'darwin',
  })
  assert.deepEqual(literals(withReadAllow.filesystem.allowRead), ['/allow/a'])
  assert.ok(withReadAllow.filesystem.allowRead?.every((entry) => typeof entry === 'object' && entry.literal === true))
  const withoutReadAllow = createSandboxConfig({ policy: policy({ readAllowPaths: [] }), sessionTempRoot: '/tmp/session-root', home: '/home/tester', platform: 'darwin' })
  assert.equal(withoutReadAllow.filesystem.allowRead, undefined)

  const mergedDeny = createSandboxConfig({
    policy: policy({ readDenyPaths: ['/b', '/c'] }),
    sessionTempRoot: '/tmp/session-root',
    home: '/home/tester',
    platform: 'darwin',
    builtinReadDenyPaths: ['/a', '/b'],
  })
  assert.deepEqual(literals(mergedDeny.filesystem.denyRead), ['/a', '/b', '/c'])

  const wrapped = createSandboxWrapConfig(workspace, policy(), '/tmp/private-temp', 'darwin')
  assert.ok(wrapped?.filesystem)
  assert.deepEqual(literals(wrapped.filesystem.allowWrite), ['/work', '/extra', '/tmp/private-temp'])
  assert.equal(typeof wrapped.filesystem.allowWrite.at(-1), 'object')
  assert.equal((wrapped.filesystem.allowWrite.at(-1) as { literal?: boolean }).literal, true)
  assert.deepEqual(wrapped.filesystem.denyWrite, workspace.filesystem.denyWrite)
  assert.deepEqual(wrapped.filesystem.denyRead, workspace.filesystem.denyRead)
  assert.deepEqual(wrapped.filesystem.allowRead, workspace.filesystem.allowRead)
  assert.equal(createSandboxWrapConfig(workspace, policy({ mode: 'read-only' }), '/tmp/private-temp', 'darwin'), undefined)
  assert.equal(createSandboxWrapConfig(workspace, policy(), '/tmp/private-temp', 'linux')?.filesystem?.allowWrite.length, 3)
  assert.equal(createSandboxWrapConfig(workspace, policy(), '/tmp/private-temp', 'win32'), undefined)
  assert.deepEqual(windows.windows, { backend: 'srt-win', srtWin: { path: 'C:\\srt\\srt-win.exe' } })
  assert.throws(() => createSandboxConfig({ policy: policy({ mode: 'workspace-write' }), platform: 'darwin' }), /session temp root/)
  assert.throws(() => createSandboxConfig({ policy: policy({ mode: 'danger-full-access' }), platform: 'darwin' }), /Unsupported restricted sandbox mode/)
})

test('session key canonicalizes policy lists and ignores process-specific temp paths', (): void => {
  const first = policy({ additionalWritableRoots: ['/b', '/a'], networkAllowlist: ['b.test', 'a.test'], readDenyPaths: ['/z', '/a'] })
  const second = policy({ additionalWritableRoots: ['/a', '/b', '/a'], networkAllowlist: ['a.test', 'b.test'], readDenyPaths: ['/a', '/z'] })
  assert.equal(sandboxSessionKey(first), sandboxSessionKey(second))
  assert.notEqual(sandboxSessionKey(first), sandboxSessionKey(policy({ additionalWritableRoots: ['/b'], networkAllowlist: ['b.test', 'a.test'], readDenyPaths: ['/z', '/a'] })))
  assert.notEqual(sandboxSessionKey(first), sandboxSessionKey(policy({ additionalWritableRoots: ['/b', '/a'], networkAllowlist: ['b.test'], readDenyPaths: ['/z', '/a'] })))
  assert.notEqual(sandboxSessionKey(policy({ readAllowPaths: ['/a'] })), sandboxSessionKey(policy({ readAllowPaths: ['/b'] })))
})

test('POSIX quoting preserves spaces, quotes, newlines and command substitutions', (): void => {
  const values = ['plain', 'two words', "single'quote", 'double"quote', 'line1\nline2', '$(touch pwned)', '`touch pwned`', '', '$HOME; rm -rf /']
  const quoted = posixShellCommand(values)
  assert.ok(quoted.includes("'single'\\''quote'"))
  if (process.platform === 'win32') return
  const directory = spawnSync('mktemp', ['-d'], { encoding: 'utf8' }).stdout.trim()
  try {
    const result = spawnSync('/bin/bash', ['-c', `printf '%s\\0' ${quoted}`], { cwd: directory, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.stdout.split('\0').slice(0, -1), values)
    assert.equal(existsSync(join(directory, 'pwned')), false)
  } finally {
    spawnSync('rm', ['-rf', directory])
  }
})

test('sandbox invocation preserves executable and argument boundaries on POSIX and Windows', (): void => {
  const args = ['-e', "console.log('a b'); `$(x)`\nline"]
  const posix = buildSandboxInvocation('/usr/bin/node', args, 'darwin')
  assert.equal(posix.binShell, '/bin/bash')
  assert.equal(posix.command, `${quotePosixShellArg('/usr/bin/node')} ${quotePosixShellArg('-e')} ${quotePosixShellArg(args[1]!)}`)
  const windows = buildSandboxInvocation('C:\\Program Files\\nodejs\\node.exe', args, 'win32')
  assert.equal(windows.command, args[1])
  assert.deepEqual(windows.binShell, { exe: 'C:\\Program Files\\nodejs\\node.exe', args: ['-e'] })
  const windowsNoArgs = buildSandboxInvocation('C:\\Program Files\\tool.exe', [], 'win32')
  assert.equal(windowsNoArgs.binShell, 'cmd.exe')
  assert.equal(windowsNoArgs.command, '"C:\\Program Files\\tool.exe"')
})

test('Windows restricted launches reject PTY and non-empty stdin that srt-win cannot forward', (): void => {
  const restricted = policy({ mode: 'read-only', workspaceRoot: 'C:\\work' })
  assert.throws(
    () => assertProcessInputSupported({ pty: true, policy: restricted }, 'win32'),
    (error: unknown) => error instanceof ToolExecutionError && error.code === 'PROCESS_UNSUPPORTED_MODE',
  )
  assert.throws(
    () => assertProcessInputSupported({ pty: false, input: 'secret', policy: restricted }, 'win32'),
    (error: unknown) => error instanceof ToolExecutionError && error.code === 'PROCESS_UNSUPPORTED_MODE',
  )
  assert.doesNotThrow(() => assertProcessInputSupported({ pty: false, input: '', policy: restricted }, 'win32'))
  assert.doesNotThrow(() => assertProcessInputSupported({ pty: true, input: 'x', policy: policy({ mode: 'danger-full-access', workspaceRoot: 'C:\\work' }) }, 'win32'))
  assert.doesNotThrow(() => assertProcessInputSupported({ pty: true, input: 'x', policy: restricted }, 'darwin'))
})

test('Windows sandbox environment overlay is inserted before the srt-win command separator without mutating the wrapper', (): void => {
  const argv = ['C:\\srt\\srt-win.exe', 'exec', '--quiet', '--', 'node.exe', '-e', 'console.log(1)']
  assert.deepEqual(appendWindowsSandboxEnvironment(argv, undefined), argv)
  assert.deepEqual(appendWindowsSandboxEnvironment(argv, { TERM: 'xterm-256color', 'BAD=KEY': 'x', 'BAD\0KEY2': 'x' }), [
    'C:\\srt\\srt-win.exe',
    'exec',
    '--quiet',
    '--env',
    'TERM=xterm-256color',
    '--',
    'node.exe',
    '-e',
    'console.log(1)',
  ])
  assert.throws(() => appendWindowsSandboxEnvironment(['C:\\srt\\srt-win.exe', 'exec'], { TERM: 'xterm-256color' }), /separator/)
})

test('wrapper TMPDIR replacement only rewrites srt first assignment and keeps user command intact', (): void => {
  const userCommand = "'echo TMPDIR=/tmp/claude --setenv TMPDIR /tmp/claude'"
  const mac = `env SANDBOX_RUNTIME=1 TMPDIR=/tmp/claude '/usr/bin/sandbox-exec' -p '(version 1)' /bin/bash -c ${userCommand}`
  const replacedMac = replaceWrapperTmpdir(mac, '/private/tmp/private temp', 'darwin')
  assert.ok(replacedMac.includes("TMPDIR='/private/tmp/private temp'"))
  assert.ok(replacedMac.endsWith(`-c ${userCommand}`))
  assert.equal(replacedMac.split('/tmp/claude').length, 3)
  const linux = `bwrap --setenv TMPDIR /tmp/claude --new-session -- /bin/bash -c ${userCommand}`
  const replacedLinux = replaceWrapperTmpdir(linux, '/tmp/private', 'linux')
  assert.ok(replacedLinux.startsWith("bwrap --setenv TMPDIR '/tmp/private'"))
  assert.ok(replacedLinux.includes('--new-session'))
  assert.ok(replacedLinux.endsWith(`-- /bin/bash -c ${userCommand}`))
  assert.equal(replacedLinux.includes('--preserve-fds'), false)
  assert.equal(replaceWrapperTmpdir(linux, '/tmp/private', 'win32'), linux)
  assert.equal(replaceWrapperTmpdir('cmd /c echo TMPDIR=/tmp/claude', 'C:\\private', 'win32'), 'cmd /c echo TMPDIR=/tmp/claude')
  assert.equal(buildSandboxInvocation('C:\\tool\\run.exe', ['--flag', 'echo hi'], 'win32').command.includes('--preserve-fds'), false)
})

test('sensitive read paths include Profile, credentials, browser profiles and stay absolute and unique', async (): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-sensitive-'))
  try {
    const homeDir = join(directory, 'home')
    await mkdir(homeDir)
    const home = await realpath(homeDir)
    const paths = sensitiveReadPaths(join(directory, 'profile'), home, 'darwin')
    assert.equal(paths[0], resolve(join(directory, 'profile')))
    assert.equal(new Set(paths).size, paths.length)
    assert.ok(paths.every((path) => isAbsolute(path)))
    for (const relative of ['.ssh', '.aws', '.gnupg', '.kube', '.azure', '.config/gcloud', '.npmrc', '.git-credentials', '.netrc']) assert.ok(paths.includes(join(home, relative)), relative)
    assert.ok(paths.includes(join(home, 'Library/Application Support/Google/Chrome')))
    assert.ok(paths.includes(join(home, 'Library/Keychains')))
    assert.ok(sensitiveReadPaths(join(directory, 'profile'), home, 'win32').includes(join(home, 'AppData/Local/Google/Chrome/User Data')))
    assert.ok(sensitiveReadPaths(join(directory, 'profile'), home, 'linux').includes(join(home, '.config/google-chrome')))
    assert.ok(sensitiveReadPaths(join(directory, 'missing-profile'), home, 'darwin').includes(resolve(join(directory, 'missing-profile'))))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('danger-full-access bypasses the sandbox and restricted failures are fail-closed', async (context): Promise<void> => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'TwilightHarness-sandbox-fail-')))
  const workspace = join(directory, 'workspace')
  await mkdir(workspace)
  context.after(async () => {
    await rm(directory, { recursive: true, force: true })
  })
  const launch = (mode: ProcessPolicy['mode']): Parameters<ReturnType<typeof createSandbox>['confine']>[0] => ({
    executable: process.execPath,
    args: ['-e', 'process.exit(0)'],
    cwd: workspace,
    policy: policy({ mode, workspaceRoot: workspace }),
    timeoutMs: 5000,
    pty: false,
  })

  const unrestrictedSandbox = createSandbox({ sessionWorkerPath: join(directory, 'missing-worker.cjs') })
  try {
    const unrestricted = await unrestrictedSandbox.confine(launch('danger-full-access'), '/nonexistent/node', false)
    assert.equal(unrestricted.runner, 'unrestricted')
    assert.equal(unrestricted.enforcement, 'none')
    assert.equal(unrestricted.executable, process.execPath)
    assert.deepEqual(unrestricted.args, ['-e', 'process.exit(0)'])
    assert.equal(unrestricted.release, undefined)
    assert.equal(unrestricted.onSessionFailure, undefined)

    const restrictedPolicy = policy({ mode: 'workspace-write', workspaceRoot: workspace })
    const privateTempForFailedLaunch = async (): Promise<string> => mkdtemp(join(await unrestrictedSandbox.tempRoot(restrictedPolicy), 'tmp-'))
    await assert.rejects(
      unrestrictedSandbox.confine(launch('workspace-write'), process.execPath, false, { privateTempDir: await privateTempForFailedLaunch() }),
      (error: unknown) => error instanceof ToolExecutionError && error.code === 'SANDBOX_UNAVAILABLE',
    )
    await assert.rejects(
      unrestrictedSandbox.confine(launch('workspace-write'), join(directory, 'missing-node'), false, { privateTempDir: await privateTempForFailedLaunch() }),
      (error: unknown) => error instanceof ToolExecutionError && error.code === 'SANDBOX_UNAVAILABLE',
    )
  } finally {
    await unrestrictedSandbox.close()
  }

  const brokenWorker = join(directory, 'broken-worker.cjs')
  await writeFile(brokenWorker, 'process.exit(1)\n')
  const brokenSandbox = createSandbox({ sessionWorkerPath: brokenWorker, initTimeoutMs: 5000 })
  try {
    const restrictedPolicy = policy({ mode: 'workspace-write', workspaceRoot: workspace })
    const privateTemp = await mkdtemp(join(await brokenSandbox.tempRoot(restrictedPolicy), 'tmp-'))
    await assert.rejects(
      brokenSandbox.confine(launch('workspace-write'), process.execPath, false, { privateTempDir: privateTemp }),
      (error: unknown) => error instanceof ToolExecutionError && error.code === 'SANDBOX_UNAVAILABLE',
    )
  } finally {
    await brokenSandbox.close()
  }
})

test('sandbox support reports the sandbox-runtime runner and current boundary', async (): Promise<void> => {
  const sandbox = createSandbox()
  try {
    const support = await sandbox.support()
    assert.equal(support.platform, process.platform)
    assert.ok(support.runner === 'sandbox-runtime' || support.runner === 'unavailable')
    if (process.platform === 'darwin' && support.runner === 'sandbox-runtime') {
      assert.equal(support.enforcement, 'full')
      assert.equal(support.available, true)
    }
    if (process.platform === 'win32' && support.runner === 'sandbox-runtime') assert.equal(support.enforcement, 'partial')
    assert.match(support.boundary, /sandbox-runtime/u)
    assert.match(support.boundary, /srt-win/u)
    assert.match(support.boundary, /MCP/u)
    assert.match(support.boundary, /danger-full-access/u)
    assert.ok(support.boundary.length <= 2000)
  } finally {
    await sandbox.close()
  }
})

test('session host failure propagates as a stable sandbox-unavailable process result and releases its lease', async (): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-session-failure-'))
  const child = new EventEmitter() as unknown as ProcessSessionInput['child']
  let listener: ((error: ToolExecutionError) => void) | undefined
  let released = 0
  const session = createProcessSession({
    context: {} as ProcessSessionInput['context'],
    id: 'session-failure-test',
    launch: { pty: false } as ProcessSessionInput['launch'],
    confined: {
      runner: 'sandbox-runtime',
      enforcement: 'full',
      executable: '/bin/bash',
      args: ['-c', 'true'],
      denialSignatures: [],
      failureSignatures: [],
      release: async (): Promise<void> => {
        released += 1
      },
      onSessionFailure: (callback: (error: ToolExecutionError) => void): (() => void) => {
        listener = callback
        return (): void => {
          listener = undefined
        }
      },
    },
    directory,
    env: {},
    child,
    signal: new AbortController().signal,
  })
  try {
    listener?.(new ToolExecutionError('SANDBOX_SESSION_FAILED', 'Sandbox session host failed; restricted process was cancelled'))
    child.emit('close')
    const result = await session.result
    assert.equal(result.status, 'sandbox-unavailable')
    assert.equal(result.runner, 'sandbox-runtime')
    assert.equal(result.error?.code, 'SANDBOX_SESSION_FAILED')
    assert.equal(result.cancellationReason, 'sandbox-session-failed')
    assert.equal(released, 1)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

const waitFor = async (predicate: () => Promise<boolean>, timeoutMs = 4000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
  }
  assert.equal(await predicate(), true, 'condition was not reached before timeout')
}

test('sandbox creates temp roots only for workspace-write and reclaims idle domain roots', async (): Promise<void> => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'TwilightHarness-roots-')))
  const rootBase = join(base, 'roots')
  const workspace = join(base, 'workspace')
  await mkdir(rootBase)
  await mkdir(workspace)
  const fakeWorker = join(base, 'fake-sandbox-worker.mjs')
  await writeFile(
    fakeWorker,
    `process.on('message', (message) => {
      if (!message || typeof message !== 'object') return
      if (message.type === 'init') process.send({ type: 'ready' })
      else if (message.type === 'wrap') process.send({ type: 'wrapped', id: message.id, argv: [${JSON.stringify(process.execPath)}, '-e', '0'] })
      else if (message.type === 'cleanup') process.send({ type: 'cleaned', id: message.id })
      else if (message.type === 'shutdown') process.exit(0)
    })
`,
  )
  const sandbox = createSandbox({ sessionWorkerPath: fakeWorker, tempRootBase: rootBase, idleTimeoutMs: 20, home: base })
  try {
    const workspacePolicy = policy({ workspaceRoot: workspace })
    const root = await sandbox.tempRoot(workspacePolicy)
    const temp = await mkdtemp(join(root, 'tmp-'))
    const confined = await sandbox.confine({ executable: process.execPath, args: ['-e', '0'], cwd: workspace, policy: workspacePolicy, timeoutMs: 5000, pty: false }, process.execPath, false, {
      privateTempDir: temp,
    })
    await confined.release?.()
    await waitFor(async () => (await readdir(rootBase)).length === 0)
    assert.deepEqual(await readdir(rootBase), [])

    const readOnlyPolicy = policy({ mode: 'read-only', workspaceRoot: workspace })
    const readOnlyTemp = join(workspace, 'readonly-tmp')
    await mkdir(readOnlyTemp, { mode: 0o700 })
    const confinedReadOnly = await sandbox.confine({ executable: process.execPath, args: ['-e', '0'], cwd: workspace, policy: readOnlyPolicy, timeoutMs: 5000, pty: false }, process.execPath, false, {
      privateTempDir: readOnlyTemp,
    })
    await confinedReadOnly.release?.()
    await new Promise<void>((resolve) => setTimeout(resolve, 80))
    assert.deepEqual(await readdir(rootBase), [])
  } finally {
    await sandbox.close()
    await rm(base, { recursive: true, force: true })
  }
})

test('failed first sandbox session initialization reclaims its domain temp root', async (): Promise<void> => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'TwilightHarness-init-root-')))
  const rootBase = join(base, 'roots')
  const workspace = join(base, 'workspace')
  await mkdir(rootBase)
  await mkdir(workspace)
  const brokenWorker = join(base, 'broken-worker.cjs')
  await writeFile(brokenWorker, 'process.exit(1)\n')
  const sandbox = createSandbox({ sessionWorkerPath: brokenWorker, tempRootBase: rootBase, initTimeoutMs: 5000, home: base })
  try {
    const workspacePolicy = policy({ workspaceRoot: workspace })
    const root = await sandbox.tempRoot(workspacePolicy)
    const privateTemp = await mkdtemp(join(root, 'tmp-'))
    await assert.rejects(
      sandbox.confine({ executable: process.execPath, args: ['-e', '0'], cwd: workspace, policy: workspacePolicy, timeoutMs: 5000, pty: false }, process.execPath, false, {
        privateTempDir: privateTemp,
      }),
      (error: unknown) => error instanceof ToolExecutionError && error.code === 'SANDBOX_UNAVAILABLE',
    )
    await waitFor(async () => (await readdir(rootBase)).length === 0)
    assert.deepEqual(await readdir(rootBase), [])
  } finally {
    await sandbox.close()
    await rm(base, { recursive: true, force: true })
  }
})

test('sandbox session shutdown kills a lingering bridge left in the host process group', { skip: process.platform === 'win32' }, async (): Promise<void> => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'TwilightHarness-host-group-')))
  const rootBase = join(base, 'roots')
  const workspace = join(base, 'workspace')
  const helperPidFile = join(base, 'helper.pid')
  await mkdir(rootBase)
  await mkdir(workspace)
  const fakeWorker = join(base, 'fake-sandbox-worker.mjs')
  await writeFile(
    fakeWorker,
    `import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
process.on('message', (message) => {
  if (!message || typeof message !== 'object') return
  if (message.type === 'init') {
    const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    writeFileSync(${JSON.stringify(helperPidFile)}, String(helper.pid))
    process.send({ type: 'ready' })
  } else if (message.type === 'wrap') process.send({ type: 'wrapped', id: message.id, argv: [${JSON.stringify(process.execPath)}, '-e', '0'] })
  else if (message.type === 'cleanup') process.send({ type: 'cleaned', id: message.id })
  else if (message.type === 'shutdown') process.exit(0)
})
`,
  )
  const sandbox = createSandbox({ sessionWorkerPath: fakeWorker, tempRootBase: rootBase, home: base })
  let helperPid = 0
  try {
    const workspacePolicy = policy({ workspaceRoot: workspace })
    const root = await sandbox.tempRoot(workspacePolicy)
    const privateTemp = await mkdtemp(join(root, 'tmp-'))
    await sandbox.confine({ executable: process.execPath, args: ['-e', '0'], cwd: workspace, policy: workspacePolicy, timeoutMs: 5000, pty: false }, process.execPath, false, {
      privateTempDir: privateTemp,
    })
    helperPid = Number(await readFile(helperPidFile, 'utf8'))
    assert.ok(helperPid > 1)
    await sandbox.close()
    await waitFor(async () => {
      try {
        process.kill(helperPid, 0)
        return false
      } catch {
        return true
      }
    })
  } finally {
    if (helperPid > 1) {
      try {
        process.kill(helperPid, 'SIGKILL')
      } catch {
        // The host process group teardown already removed the helper.
      }
    }
    await sandbox.close()
    await rm(base, { recursive: true, force: true })
  }
})

const canBlockDirectoryRemoval = (): boolean => process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0

test('sandbox close resolves even when temp root removal fails', async (): Promise<void> => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'TwilightHarness-close-roots-')))
  const rootBase = join(base, 'roots')
  await mkdir(rootBase)
  const sandbox = createSandbox({ tempRootBase: rootBase, home: base })
  const blockRemoval = canBlockDirectoryRemoval()
  try {
    await sandbox.tempRoot(policy({ workspaceRoot: base }))
    if (blockRemoval) await chmod(rootBase, 0o500)
    await sandbox.close()
    assert.equal((await readdir(rootBase)).length, blockRemoval ? 1 : 0)
  } finally {
    if (blockRemoval) await chmod(rootBase, 0o700)
    await sandbox.close().catch(() => {})
    await rm(base, { recursive: true, force: true })
  }
})

test('process finalization resolves and releases sandbox when revoke and directory cleanup fail', async (): Promise<void> => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'TwilightHarness-process-cleanup-')))
  const directory = join(base, 'process')
  const tempDirectory = join(base, 'temp')
  await mkdir(directory)
  await mkdir(tempDirectory)
  await writeFile(join(tempDirectory, 'child.txt'), 'x')
  const child = new EventEmitter() as unknown as ProcessSessionInput['child']
  const context = { active: new Set() } as unknown as ProcessSessionInput['context']
  let releaseCount = 0
  const session = createProcessSession({
    context,
    id: 'cleanup-failure-test',
    launch: { pty: false } as ProcessSessionInput['launch'],
    confined: {
      runner: 'sandbox-runtime',
      enforcement: 'full',
      executable: '/bin/bash',
      args: ['-c', 'true'],
      denialSignatures: [],
      failureSignatures: [],
      release: async (): Promise<void> => {
        releaseCount += 1
      },
    },
    directory,
    tempDirectory,
    env: {},
    child,
    signal: new AbortController().signal,
  })
  const handle = createProcessHandle(session)
  context.active.add(handle)
  const failedRevoke = Promise.reject(new Error('revoke failed'))
  failedRevoke.catch(() => {})
  session.rpcWork = failedRevoke
  const blockRemoval = canBlockDirectoryRemoval()
  if (blockRemoval) await chmod(base, 0o500)
  try {
    child.emit('message', { type: 'exit', exitCode: 0, signal: null, error: null, cancellationReason: null })
    child.emit('close')
    const result = await session.result
    assert.equal(result.status, 'completed')
    assert.equal(result.exitCode, 0)
    assert.equal(releaseCount, 1)
    handle.cancel = async () => {
      throw new Error('cancel failed')
    }
    await handle.release()
    assert.equal(context.active.has(handle), false)
  } finally {
    if (blockRemoval) await chmod(base, 0o700)
    await rm(base, { recursive: true, force: true })
  }
})
