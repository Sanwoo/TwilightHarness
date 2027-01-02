/**
 * Module: platform/sandbox/sandbox-command
 * Responsibility: build shell-safe sandbox invocations and rewrite srt's default TMPDIR to a per-process temp directory.
 * Boundary: pure command construction for POSIX and Windows argv descriptors; owns no sandbox state.
 */
import type { WindowsBinShell } from '@anthropic-ai/sandbox-runtime'

export interface SandboxInvocation {
  command: string
  binShell: string | WindowsBinShell
}

/** Single-quote a POSIX word so spaces, quotes, newlines and command substitutions stay literal. */
export const quotePosixShellArg = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`

/** Join an argv array into one POSIX shell string that reproduces the same argument boundaries. */
export const posixShellCommand = (argv: readonly string[]): string => argv.map(quotePosixShellArg).join(' ')

const quoteWindowsExecutable = (value: string): string => `"${value.replaceAll('"', '""')}"`

/**
 * Build the command and inner-shell descriptor passed to srt's wrapWithSandboxArgv.
 * POSIX wraps the full argv as a POSIX shell string. Windows hands the executable and all but the last
 * argument to srt-win as a structured binShell so MSVCRT/cmd/PowerShell quoting preserves boundaries;
 * the final argument is already the exact command/script payload for our launch forms.
 */
export const buildSandboxInvocation = (executable: string, args: readonly string[], platform: NodeJS.Platform = process.platform): SandboxInvocation => {
  if (platform !== 'win32') return { command: posixShellCommand([executable, ...args]), binShell: '/bin/bash' }
  if (args.length === 0) return { command: quoteWindowsExecutable(executable), binShell: 'cmd.exe' }
  return {
    command: args.at(-1)!,
    binShell: { exe: executable, args: args.slice(0, -1) },
  }
}

const replaceFirst = (text: string, token: string, replacement: string): string => {
  const index = text.indexOf(token)
  return index < 0 ? text : `${text.slice(0, index)}${replacement}${text.slice(index + token.length)}`
}

/**
 * srt bakes `/tmp/claude` into the wrapper as the child TMPDIR (macOS `env TMPDIR=...`,
 * Linux `--setenv TMPDIR ...`). Rewrite only that first environment assignment to the
 * per-process private temp directory; the user's quoted command is later in the string.
 * bubblewrap has no `--preserve-fds` option, so Linux keeps srt's `--new-session` untouched
 * and fd 7 remains a documented Linux limitation rather than injecting an unknown flag.
 */
export const replaceWrapperTmpdir = (wrapped: string, tempDir: string, platform: NodeJS.Platform = process.platform): string => {
  const quoted = quotePosixShellArg(tempDir)
  if (platform === 'darwin') return replaceFirst(wrapped, 'TMPDIR=/tmp/claude', `TMPDIR=${quoted}`)
  if (platform === 'linux') return replaceFirst(wrapped, '--setenv TMPDIR /tmp/claude', `--setenv TMPDIR ${quoted}`)
  return wrapped
}

/** Append `--env NAME=VALUE` overlay arguments to an srt-win argv before its `--` command separator. */
export const appendWindowsSandboxEnvironment = (argv: readonly string[], env: Readonly<Record<string, string>> | undefined): string[] => {
  const entries = Object.entries(env ?? {}).filter(([name, value]) => name.length > 0 && !name.includes('=') && !name.includes('\0') && !value.includes('\0'))
  if (!entries.length) return [...argv]
  const separator = argv.indexOf('--')
  if (separator < 0) throw new Error('Windows sandbox argv is missing the command separator')
  return [...argv.slice(0, separator), ...entries.flatMap(([name, value]) => ['--env', `${name}=${value}`]), ...argv.slice(separator)]
}
