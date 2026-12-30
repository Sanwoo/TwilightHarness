import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { delimiter, dirname, join } from 'node:path'
import { RuntimeResourceError } from './payload.ts'
import { lock, runtimeVersions, type RuntimePaths } from './runtime-definition.ts'

/** Standalone interpreters never inherit global Python packages, Node injection flags or executable search paths. */
export const runtimeEnvironment = (paths: RuntimePaths, directory: string): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(['SystemRoot', 'WINDIR', 'COMSPEC', 'TMPDIR', 'TEMP', 'TMP'].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))),
  PATH: [dirname(paths.node), dirname(paths.python)].join(delimiter),
  HOME: directory,
  USERPROFILE: directory,
  APPDATA: join(directory, 'config'),
  LOCALAPPDATA: join(directory, 'cache'),
  XDG_CACHE_HOME: join(directory, 'cache'),
  PYTHONNOUSERSITE: '1',
  PYTHONDONTWRITEBYTECODE: '1',
  npm_config_manage_package_manager_versions: 'false',
  npm_config_update_notifier: 'false',
  npm_config_offline: 'true',
  PNPM_HOME: join(directory, 'pnpm'),
  npm_config_store_dir: join(directory, 'pnpm/store'),
  npm_config_cache: join(directory, 'npm-cache'),
})

/** Bounded child execution shared by preparation checks; abort also terminates Office helper descendants. */
export const runRuntimeCommand = (executable: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<string> =>
  new Promise((resolve, reject): void => {
    signal?.throwIfAborted()
    const child = spawn(executable, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true })
    let output = ''
    let errors = ''
    let failure: Error | undefined
    const terminate = (): void => {
      if (!child.pid || child.exitCode !== null) return
      if (process.platform === 'win32') {
        const killer = spawn(join(env.SystemRoot ?? 'C:\\Windows', 'System32/taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
        killer.on('error', (): void => {
          child.kill()
        })
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          child.kill('SIGKILL')
        }
      }
    }
    const abort = (): void => {
      failure = new Error('准备已取消')
      terminate()
    }
    const timer = setTimeout((): void => {
      failure = new RuntimeResourceError('execution', '运行环境检查超时。')
      terminate()
    }, 120000)
    signal?.addEventListener('abort', abort, { once: true })
    const receive = (text: string, stderr: boolean): void => {
      if (stderr) errors += text
      else output += text
      if (output.length + errors.length > 1048576) {
        failure = new RuntimeResourceError('execution', '运行环境检查输出超限。')
        terminate()
      }
    }
    child.stdout.setEncoding('utf8').on('data', (text: string): void => receive(text, false))
    child.stderr.setEncoding('utf8').on('data', (text: string): void => receive(text, true))
    child.once('error', (error): void => {
      failure = error
    })
    child.once('close', (code): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (failure || code !== 0 || signal?.aborted)
        reject(failure ?? new RuntimeResourceError('execution', errors.includes('"code":"timeout"') ? '运行环境检查超时（"code":"timeout"）。' : '运行环境检查失败。'))
      else resolve(output.trim())
    })
    if (signal?.aborted) abort()
  })

/** Execute only pinned entry points, including every locked document distribution, before publishing an installation. */
export const smokeRuntimePayload = async (paths: RuntimePaths, directory: string, signal?: AbortSignal): Promise<void> => {
  await mkdir(directory, { recursive: true })
  const env = runtimeEnvironment(paths, directory)
  const node = await runRuntimeCommand(paths.node, ['--version'], directory, env, signal)
  const pnpm = await runRuntimeCommand(paths.node, [paths.pnpm, '--version'], directory, env, signal)
  if (node !== `v${runtimeVersions.node}` || pnpm !== runtimeVersions.pnpm) throw new RuntimeResourceError('execution', 'Node 或 pnpm 版本检查失败。')
  await runRuntimeCommand(
    paths.node,
    ['-e', `if (process.platform !== ${JSON.stringify(process.platform)} || process.arch !== ${JSON.stringify(process.arch)}) process.exit(1)`],
    directory,
    env,
    signal,
  )
  await runRuntimeCommand(
    paths.python,
    [
      '-I',
      '-B',
      '-c',
      [
        'import sys, json, platform, importlib.metadata, decimal, xml.parsers.expat, lzma, ssl, sqlite3, ctypes',
        'import numpy, pandas, docx, pptx, openpyxl, PIL, lxml, xlsxwriter',
        `assert sys.version_info[:3] == tuple(map(int, ${JSON.stringify(lock.pythonVersion)}.split(".")))`,
        `assert sys.platform == ${JSON.stringify(process.platform)} and platform.machine().lower() in ${process.arch === 'arm64' ? '["arm64", "aarch64"]' : '["x86_64", "amd64"]'}`,
        `versions = json.loads(${JSON.stringify(JSON.stringify(lock.pythonPackages))})`,
        'assert all(importlib.metadata.version(name) == version for name, version in versions.items())',
        'assert numpy.arange(4).sum() == 6',
        'assert pandas.DataFrame({"n": [1, 2]}).n.sum() == 3',
      ].join('\n'),
    ],
    directory,
    env,
    signal,
  )
  await runRuntimeCommand(paths.python, ['-I', '-B', '-m', 'pip', 'check'], directory, env, signal)
  const officeOutput = await runRuntimeCommand(paths.node, [paths.office, 'capabilities', '--json'], directory, env, signal)
  let office: { runtime?: { version?: string; backend?: string } }
  try {
    office = JSON.parse(officeOutput) as { runtime?: { version?: string; backend?: string } }
  } catch {
    throw new RuntimeResourceError('execution', 'Office 引擎检查失败。')
  }
  if (office.runtime?.version !== runtimeVersions.office || office.runtime.backend !== (process.platform === 'linux' ? 'wasm' : 'native'))
    throw new RuntimeResourceError('execution', 'Office 引擎版本或平台检查失败。')
}
