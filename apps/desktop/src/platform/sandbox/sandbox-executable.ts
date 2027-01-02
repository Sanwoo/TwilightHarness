/**
 * Module: platform/sandbox/sandbox-executable
 * Responsibility: resolve controlled system/runtime executable paths and merge the sandbox session PATH.
 * Boundary: path lookup only; callers supply validated names and roots.
 */
import { constants } from 'node:fs'
import { access, realpath } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import type { ShellName } from '@workspace/shared/capabilities'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'

export const systemPath = (): string => (process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32') : '/usr/bin:/bin:/usr/sbin:/sbin')

export const executablePath = async (name: string, path = systemPath()): Promise<string> => {
  if (!isAbsolute(name) && /[/\\]/u.test(name)) throw new ToolExecutionError('PROCESS_INVALID_EXECUTABLE', 'Use an absolute executable or a name from the controlled PATH')
  const candidates = isAbsolute(name) ? [name] : path.split(delimiter).flatMap((root) => (process.platform === 'win32' && !/\.exe$/iu.test(name) ? [join(root, `${name}.exe`)] : [join(root, name)]))
  for (const candidate of candidates) {
    if (
      await access(candidate, process.platform === 'win32' ? constants.F_OK : constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return realpath(candidate)
  }
  throw new ToolExecutionError('PROCESS_EXECUTABLE_MISSING', `Executable is unavailable: ${name}`)
}

export const shellExecutable = async (name: ShellName): Promise<string> => {
  if (name === 'bash') return executablePath(process.platform === 'win32' ? join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git/bin/bash.exe') : '/bin/bash')
  const roots =
    process.platform === 'win32'
      ? [join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell/7/pwsh.exe')]
      : ['/usr/bin/pwsh', '/usr/local/bin/pwsh', '/opt/homebrew/bin/pwsh', '/opt/microsoft/powershell/7/pwsh']
  for (const path of roots) {
    const found = await executablePath(path).catch(() => undefined)
    if (found) return found
  }
  throw new ToolExecutionError('PROCESS_EXECUTABLE_MISSING', 'PowerShell 7 (pwsh) is not installed')
}

/** System PATH plus common macOS/Linux package-manager locations checked by support and session execution. */
export const sessionSystemPath = (): string => (process.platform === 'win32' ? systemPath() : `${systemPath()}:/usr/local/bin:/opt/homebrew/bin`)

/** Join a caller-supplied controlled PATH with the session PATH, preserving order and removing duplicates. */
export const mergeSessionPath = (path: string | undefined): string => {
  const entries = [path ?? '', sessionSystemPath()].flatMap((value) => value.split(delimiter)).filter((entry) => entry.length > 0)
  const seen = new Set<string>()
  return entries
    .filter((entry) => {
      const key = process.platform === 'win32' ? entry.toLowerCase() : entry
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .join(delimiter)
}
