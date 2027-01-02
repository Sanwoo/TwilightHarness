import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { ProcessPolicy } from '@workspace/shared/capabilities'
import { createSandbox, systemPath } from '../src/platform/sandbox/sandbox.ts'

const sourceWorker = fileURLToPath(new URL('../src/platform/sandbox/sandbox-session-worker.ts', import.meta.url))
const macOnly = { skip: process.platform !== 'darwin' }

interface ConfinedRunResult {
  code: number | null
  stdout: string
  stderr: string
  fd7: string
  privateTempDir: string
}

interface TestDirectories {
  directory: string
  workspace: string
  home: string
  roots: string
}

const createTestDirectories = async (prefix: string): Promise<TestDirectories> => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  const workspace = join(directory, 'workspace')
  const home = join(directory, 'home')
  const roots = join(directory, 'roots')
  await Promise.all([mkdir(workspace), mkdir(roots), mkdir(join(home, '.npm', '_logs'), { recursive: true }), mkdir(join(home, '.claude', 'debug'), { recursive: true })])
  return { directory, workspace, home, roots }
}

/** Create `/tmp/claude` so denied probes hit the sandbox instead of ENOENT, and remove it only when we created it. */
const prepareClaudeTmp = async (): Promise<() => Promise<void>> => {
  const existed = existsSync('/tmp/claude')
  await mkdir('/tmp/claude', { recursive: true })
  return async (): Promise<void> => {
    if (existed) return
    const entries = await readdir('/tmp/claude').catch(() => ['kept'])
    if (entries.length === 0) await rm('/tmp/claude', { recursive: true, force: true }).catch(() => {})
  }
}

const runConfined = async (
  sandbox: ReturnType<typeof createSandbox>,
  input: { policy: ProcessPolicy; cwd: string; home: string; script: string; privateTempDir: string; control?: boolean },
): Promise<ConfinedRunResult> => {
  const path = [dirname(process.execPath), systemPath()].join(delimiter)
  const confined = await sandbox.confine(
    {
      executable: process.execPath,
      args: ['-e', input.script],
      cwd: input.cwd,
      policy: input.policy,
      timeoutMs: 10000,
      pty: false,
    },
    process.execPath,
    input.control ?? false,
    { privateTempDir: input.privateTempDir, path },
  )
  const env: Record<string, string> = {
    PATH: path,
    HOME: input.home,
    TMPDIR: input.privateTempDir,
    TMP: input.privateTempDir,
    TEMP: input.privateTempDir,
    LANG: 'en_US.UTF-8',
    LC_ALL: 'C',
    ...(input.control ? { TWILIGHT_PROCESS_CONTROL: 'pipe' } : {}),
  }
  const stdio: ('pipe' | 'ignore')[] = input.control ? ['pipe', 'pipe', 'pipe', 'ignore', 'ignore', 'ignore', 'ignore', 'pipe'] : ['pipe', 'pipe', 'pipe']
  const child = spawn(confined.executable, confined.args, { cwd: input.cwd, env, stdio, detached: process.platform !== 'win32', windowsHide: true })
  let stdout = ''
  let stderr = ''
  let fd7 = ''
  child.stdout?.setEncoding('utf8').on('data', (text: string): void => {
    stdout += text
  })
  child.stderr?.setEncoding('utf8').on('data', (text: string): void => {
    stderr += text
  })
  const control = child.stdio.at(7)
  if (control && 'setEncoding' in control)
    control.setEncoding('utf8').on('data', (text: string): void => {
      fd7 += text
    })
  const code = await new Promise<number | null>((resolve, reject): void => {
    const timer = setTimeout((): void => {
      child.kill('SIGKILL')
    }, 15000)
    child.once('error', (error): void => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('close', (exitCode): void => {
      clearTimeout(timer)
      resolve(exitCode)
    })
  })
  await confined.release?.()
  return { code, stdout, stderr, fd7, privateTempDir: input.privateTempDir }
}

test('sandbox-runtime workspace-write allows workspace/extra/private temp writes and denies outside, HOME and default exceptions', macOnly, async (): Promise<void> => {
  const { directory, workspace, home, roots } = await createTestDirectories('TwilightHarness-srt-work-')
  const extra = join(directory, 'extra')
  const outside = join(directory, 'outside')
  await Promise.all([mkdir(extra), mkdir(outside)])
  const secret = join(outside, 'secret.txt')
  await writeFile(secret, 'secret-value')
  const cleanupClaude = await prepareClaudeTmp()
  const claudeProbe = `/tmp/claude/srt-work-${process.pid}-${Date.now()}.txt`
  const npmProbe = join(home, '.npm', '_logs', 'probe.txt')
  const debugProbe = join(home, '.claude', 'debug', 'probe.txt')
  const homeProbe = join(home, 'other.txt')
  const sandbox = createSandbox({ sessionWorkerPath: sourceWorker, tempRootBase: roots, home })
  try {
    const policy: ProcessPolicy = { mode: 'workspace-write', workspaceRoot: workspace, additionalWritableRoots: [extra], readDenyPaths: [secret] }
    const privateTempDir = await mkdtemp(join(await sandbox.tempRoot(policy), 'tmp-'))
    const script = `
      const fs = require('node:fs');
      const path = require('node:path');
      const log = (line) => process.stdout.write(line + '\\n');
      log('HOME_VALUE:' + process.env.HOME);
      try { fs.writeFileSync(path.join(${JSON.stringify(workspace)}, 'inside.txt'), 'inside'); log('INSIDE_WRITE_OK'); } catch (error) { log('INSIDE_WRITE_DENIED:' + error.code); }
      try { fs.writeFileSync(path.join(${JSON.stringify(extra)}, 'extra.txt'), 'extra'); log('EXTRA_WRITE_OK'); } catch (error) { log('EXTRA_WRITE_DENIED:' + error.code); }
      try { fs.writeFileSync(${JSON.stringify(join(outside, 'outside.txt'))}, 'outside'); log('OUTSIDE_WRITE_OK'); } catch (error) { log('OUTSIDE_WRITE_DENIED:' + error.code); }
      try { fs.writeFileSync(path.join(process.env.TMPDIR, 'temp.txt'), 'temp'); log('TEMP_WRITE_OK'); } catch (error) { log('TEMP_WRITE_DENIED:' + error.code); }
      try { fs.writeFileSync(${JSON.stringify(claudeProbe)}, 'x'); log('CLAUDE_WRITE_OK'); } catch (error) { log('CLAUDE_WRITE_DENIED:' + error.code); }
      try { fs.writeFileSync(${JSON.stringify(npmProbe)}, 'x'); log('NPM_WRITE_OK'); } catch (error) { log('NPM_WRITE_DENIED:' + error.code); }
      try { fs.writeFileSync(${JSON.stringify(debugProbe)}, 'x'); log('DEBUG_WRITE_OK'); } catch (error) { log('DEBUG_WRITE_DENIED:' + error.code); }
      try { fs.writeFileSync(${JSON.stringify(homeProbe)}, 'x'); log('HOME_WRITE_OK'); } catch (error) { log('HOME_WRITE_DENIED:' + error.code); }
      try { log('SECRET_READ:' + fs.readFileSync(${JSON.stringify(secret)}, 'utf8')); } catch (error) { log('SECRET_READ_DENIED:' + error.code); }
    `
    const result = await runConfined(sandbox, { policy, cwd: workspace, home, script, privateTempDir })
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, new RegExp(`HOME_VALUE:${home.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}`, 'u'))
    assert.match(result.stdout, /INSIDE_WRITE_OK/u)
    assert.match(result.stdout, /EXTRA_WRITE_OK/u)
    assert.match(result.stdout, /TEMP_WRITE_OK/u)
    for (const label of ['OUTSIDE', 'CLAUDE', 'NPM', 'DEBUG', 'HOME']) {
      assert.match(result.stdout, new RegExp(`${label}_WRITE_DENIED:(EPERM|EACCES)`, 'u'))
      assert.doesNotMatch(result.stdout, new RegExp(`${label}_WRITE_DENIED:ENOENT`, 'u'))
    }
    assert.match(result.stdout, /SECRET_READ_DENIED:(EPERM|EACCES)/u)
    assert.doesNotMatch(result.stdout, /SECRET_READ:secret-value/u)
    assert.doesNotMatch(result.stdout, /(?:OUTSIDE|CLAUDE|NPM|DEBUG|HOME)_WRITE_OK/u)
    assert.equal(await readFile(join(workspace, 'inside.txt'), 'utf8'), 'inside')
    assert.equal(await readFile(join(extra, 'extra.txt'), 'utf8'), 'extra')
    assert.equal(await readFile(join(result.privateTempDir, 'temp.txt'), 'utf8'), 'temp')
    assert.equal(await readFile(secret, 'utf8'), 'secret-value')
    for (const path of [join(outside, 'outside.txt'), claudeProbe, npmProbe, debugProbe, homeProbe]) await assert.rejects(readFile(path), { code: 'ENOENT' })
  } finally {
    await sandbox.close()
    await cleanupClaude()
    await rm(directory, { recursive: true, force: true })
  }
})

test('sandbox-runtime read-only denies workspace, temp, HOME and default exception writes while allowing reads', macOnly, async (): Promise<void> => {
  const { directory, workspace, home, roots } = await createTestDirectories('TwilightHarness-srt-readonly-')
  const tempDir = join(directory, 'temp')
  await mkdir(tempDir)
  await writeFile(join(workspace, 'visible.txt'), 'visible')
  const cleanupClaude = await prepareClaudeTmp()
  const tmpProbe = `/tmp/srt-readonly-probe-${process.pid}.txt`
  const claudeProbe = `/tmp/claude/srt-readonly-probe-${process.pid}.txt`
  const homeProbe = join(home, 'blocked.txt')
  const npmProbe = join(home, '.npm', '_logs', 'blocked.txt')
  const debugProbe = join(home, '.claude', 'debug', 'blocked.txt')
  const sandbox = createSandbox({ sessionWorkerPath: sourceWorker, tempRootBase: roots, home })
  try {
    const policy: ProcessPolicy = { mode: 'read-only', workspaceRoot: workspace, additionalWritableRoots: [] }
    const script = `
      const fs = require('node:fs');
      const path = require('node:path');
      const log = (line) => process.stdout.write(line + '\\n');
      try { log('READ_OK:' + fs.readFileSync(path.join(${JSON.stringify(workspace)}, 'visible.txt'), 'utf8')); } catch (error) { log('READ_FAIL:' + error.code); }
      const probes = {
        WORKSPACE: path.join(${JSON.stringify(workspace)}, 'blocked.txt'),
        TEMP: path.join(process.env.TMPDIR, 'blocked.txt'),
        TMP: ${JSON.stringify(tmpProbe)},
        CLAUDE: ${JSON.stringify(claudeProbe)},
        HOME: ${JSON.stringify(homeProbe)},
        NPM: ${JSON.stringify(npmProbe)},
        DEBUG: ${JSON.stringify(debugProbe)},
      };
      for (const [label, probe] of Object.entries(probes)) {
        try { fs.writeFileSync(probe, 'x'); log(label + '_WRITE_OK'); } catch (error) { log(label + '_WRITE_DENIED:' + error.code); }
      }
    `
    const result = await runConfined(sandbox, { policy, cwd: workspace, home, script, privateTempDir: tempDir })
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, /READ_OK:visible/u)
    for (const label of ['WORKSPACE', 'TEMP', 'TMP', 'CLAUDE', 'HOME', 'NPM', 'DEBUG']) {
      assert.match(result.stdout, new RegExp(`${label}_WRITE_DENIED:(EPERM|EACCES)`, 'u'))
      assert.doesNotMatch(result.stdout, new RegExp(`${label}_WRITE_DENIED:ENOENT`, 'u'))
    }
    assert.doesNotMatch(result.stdout, /_WRITE_OK/u)
    for (const path of [join(workspace, 'blocked.txt'), join(tempDir, 'blocked.txt'), tmpProbe, claudeProbe, homeProbe, npmProbe, debugProbe]) await assert.rejects(readFile(path), { code: 'ENOENT' })
  } finally {
    await sandbox.close()
    await cleanupClaude()
    await rm(directory, { recursive: true, force: true })
  }
})

test('sandbox-runtime readAllowPaths exposes the runtime path while Profile siblings stay denied', macOnly, async (): Promise<void> => {
  const { directory, workspace, home, roots } = await createTestDirectories('TwilightHarness-srt-readallow-')
  const profile = join(directory, 'profile')
  const runtime = join(profile, 'runtime')
  await mkdir(profile)
  await mkdir(runtime)
  await writeFile(join(profile, 'secret.txt'), 'secret-value')
  await writeFile(join(runtime, 'allow.txt'), 'runtime-value')
  const tempDir = join(directory, 'temp')
  await mkdir(tempDir)
  const sandbox = createSandbox({ sessionWorkerPath: sourceWorker, tempRootBase: roots, home, profileDirectory: profile })
  try {
    const policy: ProcessPolicy = { mode: 'read-only', workspaceRoot: workspace, additionalWritableRoots: [], readAllowPaths: [runtime] }
    const script = `
      const fs = require('node:fs');
      const log = (line) => process.stdout.write(line + '\\n');
      try { log('RUNTIME_READ_OK:' + fs.readFileSync(${JSON.stringify(join(runtime, 'allow.txt'))}, 'utf8')); } catch (error) { log('RUNTIME_READ_DENIED:' + error.code); }
      try { log('PROFILE_SECRET:' + fs.readFileSync(${JSON.stringify(join(profile, 'secret.txt'))}, 'utf8')); } catch (error) { log('PROFILE_SECRET_DENIED:' + error.code); }
    `
    const result = await runConfined(sandbox, { policy, cwd: workspace, home, script, privateTempDir: tempDir })
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, /RUNTIME_READ_OK:runtime-value/u)
    assert.match(result.stdout, /PROFILE_SECRET_DENIED:(EPERM|EACCES)/u)
    assert.doesNotMatch(result.stdout, /PROFILE_SECRET:secret-value/u)
  } finally {
    await sandbox.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('sandbox-runtime same-domain processes have isolated private temp write roots', macOnly, async (): Promise<void> => {
  const { directory, workspace, home, roots } = await createTestDirectories('TwilightHarness-srt-isolation-')
  const sandbox = createSandbox({ sessionWorkerPath: sourceWorker, tempRootBase: roots, home })
  try {
    const policy: ProcessPolicy = { mode: 'workspace-write', workspaceRoot: workspace, additionalWritableRoots: [] }
    const root = await sandbox.tempRoot(policy)
    const [tempA, tempB] = await Promise.all([mkdtemp(join(root, 'tmp-')), mkdtemp(join(root, 'tmp-'))])
    const scriptA = `
      const fs = require('node:fs');
      const path = require('node:path');
      const log = (line) => process.stdout.write(line + '\\n');
      try { fs.writeFileSync(path.join(process.env.TMPDIR, 'from-a.txt'), 'A'); log('A_WRITE_OK'); } catch (error) { log('A_WRITE_DENIED:' + error.code); }
    `
    const scriptB = `
      const fs = require('node:fs');
      const path = require('node:path');
      const log = (line) => process.stdout.write(line + '\\n');
      try { fs.writeFileSync(${JSON.stringify(join(tempA, 'intruder.txt'))}, 'B'); log('CROSS_WRITE_OK'); } catch (error) { log('CROSS_WRITE_DENIED:' + error.code); }
      try { fs.writeFileSync(path.join(process.env.TMPDIR, 'from-b.txt'), 'B'); log('B_WRITE_OK'); } catch (error) { log('B_WRITE_DENIED:' + error.code); }
    `
    const [resultA, resultB] = await Promise.all([
      runConfined(sandbox, { policy, cwd: workspace, home, script: scriptA, privateTempDir: tempA }),
      runConfined(sandbox, { policy, cwd: workspace, home, script: scriptB, privateTempDir: tempB }),
    ])
    assert.equal(resultA.code, 0, resultA.stderr)
    assert.equal(resultB.code, 0, resultB.stderr)
    assert.match(resultA.stdout, /A_WRITE_OK/u)
    assert.match(resultB.stdout, /B_WRITE_OK/u)
    assert.match(resultB.stdout, /CROSS_WRITE_DENIED:(EPERM|EACCES)/u)
    assert.doesNotMatch(resultB.stdout, /CROSS_WRITE_DENIED:ENOENT/u)
    assert.doesNotMatch(resultB.stdout, /CROSS_WRITE_OK/u)
    assert.equal(await readFile(join(tempA, 'from-a.txt'), 'utf8'), 'A')
    assert.equal(await readFile(join(tempB, 'from-b.txt'), 'utf8'), 'B')
    await assert.rejects(readFile(join(tempA, 'intruder.txt')), { code: 'ENOENT' })
  } finally {
    await sandbox.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('sandbox-runtime default-deny network blocks loopback connections', macOnly, async (): Promise<void> => {
  const { directory, workspace, home, roots } = await createTestDirectories('TwilightHarness-srt-net-')
  const tempDir = join(directory, 'temp')
  await mkdir(tempDir)
  let hits = 0
  const server = createServer((_request, response) => {
    hits += 1
    response.end('reachable')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const sandbox = createSandbox({ sessionWorkerPath: sourceWorker, tempRootBase: roots, home })
  try {
    const policy: ProcessPolicy = { mode: 'read-only', workspaceRoot: workspace, additionalWritableRoots: [] }
    const script = `
      const net = require('node:net');
      const log = (line) => process.stdout.write(line + '\\n');
      const socket = net.connect(${address.port}, '127.0.0.1');
      socket.setTimeout(1500);
      socket.on('connect', () => { log('NETWORK_ALLOWED'); socket.destroy(); });
      socket.on('timeout', () => { log('NETWORK_DENIED:timeout'); socket.destroy(); });
      socket.on('error', (error) => { log('NETWORK_DENIED:' + error.code); });
      setTimeout(() => process.exit(0), 2000);
    `
    const result = await runConfined(sandbox, { policy, cwd: workspace, home, script, privateTempDir: tempDir })
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, /NETWORK_DENIED/u)
    assert.doesNotMatch(result.stdout, /NETWORK_ALLOWED/u)
    assert.equal(hits, 0)
  } finally {
    await sandbox.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
  }
})

test('sandbox-runtime wrapper preserves the fd 7 control channel on macOS', macOnly, async (): Promise<void> => {
  const { directory, workspace, home, roots } = await createTestDirectories('TwilightHarness-srt-fd7-')
  const sandbox = createSandbox({ sessionWorkerPath: sourceWorker, tempRootBase: roots, home })
  try {
    const policy: ProcessPolicy = { mode: 'workspace-write', workspaceRoot: workspace, additionalWritableRoots: [] }
    const privateTempDir = await mkdtemp(join(await sandbox.tempRoot(policy), 'tmp-'))
    const script = `
      const net = require('node:net');
      const socket = new net.Socket({ fd: 7, readable: true, writable: true });
      socket.write('FD7_OK\\n');
      setTimeout(() => process.exit(0), 300);
    `
    const result = await runConfined(sandbox, { policy, cwd: workspace, home, script, privateTempDir, control: true })
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.fd7, /FD7_OK/u)
  } finally {
    await sandbox.close()
    await rm(directory, { recursive: true, force: true })
  }
})
