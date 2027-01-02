/**
 * Module: platform/sandbox/sandbox-policy
 * Responsibility: map trusted ProcessPolicy values into one sandbox-runtime configuration and domain session keys.
 * Boundary: pure policy translation; never reads project files or the user's srt settings.
 */
import type { FilesystemPathEntry, SandboxRuntimeConfig } from '@anthropic-ai/sandbox-runtime'
import type { ProcessPolicy } from '@workspace/shared/capabilities'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export interface SandboxConfigInput {
  policy: ProcessPolicy
  sessionTempRoot?: string
  home?: string
  platform?: NodeJS.Platform
  srtWinPath?: string
  builtinReadDenyPaths?: readonly string[]
}

const unique = (values: readonly string[]): string[] => [...new Set(values)]

/** Mark every trusted path literal so glob characters in directory names never widen or narrow matching. */
const literalPath = (path: string): FilesystemPathEntry => ({ path, literal: true })

/** Default convenience write exceptions injected by srt; restricted modes deny them explicitly. */
export const defaultWriteDenyPaths = (home: string = homedir(), platform: NodeJS.Platform = process.platform): string[] => {
  const paths = [join(resolve(home), '.npm', '_logs'), join(resolve(home), '.claude', 'debug')]
  if (platform !== 'win32') paths.push('/tmp/claude', '/private/tmp/claude')
  return unique(paths)
}

/** Stable key for one trust domain: effective policy only, excluding per-process temp directories. */
export const sandboxSessionKey = (policy: ProcessPolicy): string =>
  JSON.stringify({
    mode: policy.mode,
    workspaceRoot: policy.workspaceRoot,
    additionalWritableRoots: [...unique(policy.additionalWritableRoots)].sort(),
    networkAllowlist: [...unique(policy.networkAllowlist ?? [])].sort(),
    readDenyPaths: [...unique(policy.readDenyPaths ?? [])].sort(),
    readAllowPaths: [...unique(policy.readAllowPaths ?? [])].sort(),
  })

/** Build the complete srt config. Unsupported or unexpected modes never silently widen access. */
export const createSandboxConfig = ({ policy, sessionTempRoot, home = homedir(), platform = process.platform, srtWinPath, builtinReadDenyPaths = [] }: SandboxConfigInput): SandboxRuntimeConfig => {
  if (policy.mode !== 'read-only' && policy.mode !== 'workspace-write') throw new Error(`Unsupported restricted sandbox mode: ${String(policy.mode)}`)
  if (policy.mode === 'workspace-write' && !sessionTempRoot) throw new Error('workspace-write sandbox config requires a session temp root')
  // POSIX gets each process's private temp directory added by the worker through per-wrap customConfig.
  // Windows srt-win rejects per-exec allowWrite and cannot redirect HOME/TEMP into a per-process directory,
  // so the domain session keeps its shared temp root writable (same-domain processes can write under it);
  // the restricted child runs as srt-sandbox with that shared machine-level account profile instead of
  // process-launch's HOME/TEMP.
  const allowWrite = policy.mode === 'workspace-write' ? unique([policy.workspaceRoot, ...policy.additionalWritableRoots, ...(platform === 'win32' ? [sessionTempRoot!] : [])]) : []
  // Windows srt-win has no profile read grant in Twilight installs; read-only still needs its authorized roots readable.
  const allowRead = unique([...(policy.readAllowPaths ?? []), ...(platform === 'win32' && policy.mode === 'read-only' ? [policy.workspaceRoot, ...policy.additionalWritableRoots] : [])])
  return {
    network: {
      allowedDomains: unique(policy.networkAllowlist ?? []),
      deniedDomains: [],
      strictAllowlist: true,
    },
    filesystem: {
      allowWrite: allowWrite.map(literalPath),
      ...(allowRead.length ? { allowRead: allowRead.map(literalPath) } : {}),
      denyWrite: defaultWriteDenyPaths(home, platform).map(literalPath),
      denyRead: unique([...builtinReadDenyPaths, ...(policy.readDenyPaths ?? [])]).map(literalPath),
    },
    allowAppleEvents: false,
    enableWeakerNestedSandbox: false,
    enableWeakerNetworkIsolation: false,
    allowNestedUserNamespaces: false,
    allowPty: platform === 'darwin',
    ...(platform === 'win32' && srtWinPath ? { windows: { backend: 'srt-win' as const, srtWin: { path: srtWinPath } } } : {}),
  }
}

/** Per-exec POSIX override: keep the session's deny/read lists and add only this process's private temp directory. */
export const createSandboxWrapConfig = (
  config: SandboxRuntimeConfig,
  policy: ProcessPolicy,
  privateTempDir: string | undefined,
  platform: NodeJS.Platform = process.platform,
): Partial<SandboxRuntimeConfig> | undefined => {
  if (platform === 'win32' || !privateTempDir || policy.mode !== 'workspace-write') return undefined
  return {
    filesystem: {
      ...config.filesystem,
      allowWrite: [...config.filesystem.allowWrite, literalPath(privateTempDir)],
    },
  }
}
