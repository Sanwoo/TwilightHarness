/**
 * Plugin package process execution, source inspection, scope fingerprinting and staging preparation.
 * ProcessHost owns scrubbed environments; no model code or shell interpolation participates in package calls.
 */
import { type PluginInspection, type PluginReceipt, PluginManifestSchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { preparePluginInstallation, type PluginInstallation } from './plugin-installation.ts'
import { PackageMetadataSchema, inspectLocalPluginSource, pluginCompatibility } from './plugin-package.ts'
import type { PluginManagerState } from './plugin-manager-state.ts'
import type { PluginOperationAuthority } from './plugin-manager-types.ts'
import { optionalPluginFile, readPluginDependencies, redactPluginText } from './plugin-manager-utils.ts'

/** Run a pinned pnpm command through the process host and record its bounded receipt output. */
export const runPluginPackageProcess = async (state: PluginManagerState, args: string[], authority: PluginOperationAuthority, receipt: PluginReceipt, cwd = state.directory): Promise<void> => {
  await authority.guard()
  authority.signal.throwIfAborted()
  // The process host verifies the runtime again at every launch; retain only the pinned invocation paths.
  const paths = (state.invocation ??= await state.runtime.resolve())
  await authority.guard()
  authority.signal.throwIfAborted()
  // ProcessHost supplies a scrubbed environment. No model code or shell interpolation participates.
  const handle = await state.processes.start(
    {
      executable: paths.node,
      args: [
        paths.pnpm,
        ...args,
        '--config.manage-package-manager-versions=false',
        '--config.update-notifier=false',
        '--config.offline=false',
        '--config.strict-dep-builds=false',
        `--config.store-dir=${join(state.directory, '.store')}`,
        '--config.fetch-retries=0',
        '--config.extend-node-path=false',
      ],
      cwd,
      policy: { mode: 'danger-full-access', workspaceRoot: cwd, additionalWritableRoots: [] },
      timeoutMs: 300000,
      pty: false,
    },
    authority.signal,
  )
  try {
    const result = await handle.result
    receipt.packageResult = { exitCode: result.exitCode, status: result.status, output: redactPluginText(result.stdout + result.stderr), truncated: result.truncated }
    if (result.status === 'runner-failed') {
      state.processUnsettled = true
      receipt.phase = 'unknown'
      receipt.application = 'unknown'
    }
    if (result.status !== 'completed')
      throw new Error(result.status === 'cancelled' ? 'Package operation cancelled after process-tree cleanup' : `Package operation ${result.status}; exit ${result.exitCode}`)
  } finally {
    await handle.release()
  }
}

/** Resolve a local package directory or registry spec into a verified plugin inspection. */
export const inspectPluginSource = async (state: PluginManagerState, source: string, authority: PluginOperationAuthority, receipt: PluginReceipt, computeDigest = true): Promise<PluginInspection> => {
  const local = await inspectLocalPluginSource(source, authority.signal, computeDigest)
  if (local) return local
  const kind = 'registry'
  if (!/^(?:@[a-z0-9_-]+\/)?[a-z0-9][a-z0-9._-]*(?:@[a-zA-Z0-9.*^~<>=| -]+)?$/.test(source) || source.startsWith('-'))
    throw new Error('Use an absolute local package directory or a registry package spec; URLs, Git sources and executable text are not admitted')
  await runPluginPackageProcess(state, ['view', source, 'name', 'version', 'twilight', '--json'], authority, receipt)
  const raw = parseDto(PackageMetadataSchema, JSON.parse(receipt.packageResult!.output))
  const manifest = parseDto(PluginManifestSchema, raw.twilight)
  if (!('version' in raw) || raw.version !== manifest.version) throw new Error('Package and plugin versions must match')
  const reason = pluginCompatibility(manifest)
  return { source: `${raw.name}@${manifest.version}`, kind, packageName: raw.name, manifest, compatible: !reason, reason }
}

/** Hash the pnpm workspace manifest, lockfile, modules metadata and top-level module entry mtimes. */
export const fingerprintPluginScope = (state: PluginManagerState): string =>
  createHash('sha256')
    .update(
      JSON.stringify(['package.json', 'pnpm-lock.yaml', 'node_modules/.modules.yaml'].map((name) => optionalPluginFile(join(state.directory, name)))) +
        JSON.stringify(
          existsSync(join(state.directory, 'node_modules'))
            ? readdirSync(join(state.directory, 'node_modules')).map((name) => {
                const path = join(state.directory, 'node_modules', name)
                return [name, statSync(path, { throwIfNoEntry: false })?.mtimeMs]
              })
            : [],
        ),
    )
    .digest('hex')

/** Prepare a staged installation that protects every other manifest package and optionally replaces the target. */
export const preparePluginInstallationFor = (state: PluginManagerState, operationId: string, packageName: string, pluginId: string, replacing: boolean): Promise<PluginInstallation> => {
  const dependencies = readPluginDependencies(state.manifestPath)
  return preparePluginInstallation({
    directory: state.directory,
    target: { operationId, packageName, pluginId },
    protectedPackages: [...dependencies.keys()].filter((name) => name !== packageName),
    replacing,
  })
}
