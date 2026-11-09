import { packagedTarget } from './packaged-target.ts'
import { executionUnpack } from './execution-manifest.ts'
import { cp, rm, writeFile, readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { run } from './build-process.ts'
import { stageBrowser } from './stage-browser.ts'
import { auditPackage } from './audit-package.ts'
import { recordInstaller } from './installer-manifest.ts'
import { preparePrimaryRuntime } from './prepare-primary-runtime.ts'
import { runtimeTarget } from '../src/primary-runtime/pins.ts'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const stage = join(root, '.desktop-stage')
const { version: electronVersion } = createRequire(import.meta.url)('electron/package.json') as { version: string }
await rm(stage, { recursive: true, force: true })
await run('pnpm', ['--filter', '@workspace/desktop', 'deploy', '--legacy', '--prod', '--frozen-lockfile', '--ignore-scripts', stage], root)
const ptyPrebuilds = join(stage, 'node_modules/node-pty/prebuilds')
const native = packagedTarget(process.platform, process.arch)
for (const name of await readdir(join(stage, 'node_modules'))) {
  if (name.startsWith('sherpa-onnx-') && name !== 'sherpa-onnx-node' && name !== native.speechPackage) await rm(join(stage, 'node_modules', name), { recursive: true })
}
for (const target of await readdir(ptyPrebuilds)) if (target !== native.target) await rm(join(ptyPrebuilds, target), { recursive: true })
await rm(join(stage, 'node_modules/node-pty/third_party'), { recursive: true, force: true })
// Consume the renderer build artifact; desktop never imports renderer source.
await cp(join(root, 'apps/renderer/dist'), join(stage, 'renderer'), { recursive: true })
await stageBrowser(join(stage, 'browser'))
const target = runtimeTarget(process.platform, process.arch)
if (!target) throw new Error(`Unsupported runtime platform: ${process.platform}/${process.arch}`)
const payload = await preparePrimaryRuntime(target)
await cp(payload.root, join(stage, 'primary-runtime'), { recursive: true, verbatimSymlinks: true })
// Anchor the external payload inventory inside ASAR, alongside the code that verifies it.
await writeFile(join(stage, 'dist/primary-runtime.sha256'), `${payload.sha256}\n`)
const configuration = JSON.parse(await readFile(join(root, 'apps/desktop/electron-builder.json'), 'utf8')) as { asarUnpack: string[] }
const configPath = join(stage, 'electron-builder.json')
await writeFile(configPath, JSON.stringify({ ...configuration, asarUnpack: [...configuration.asarUnpack, ...executionUnpack] }))
await run(
  'pnpm',
  ['exec', 'electron-builder', ...(process.argv.includes('--installer') ? [] : ['--dir']), '--publish', 'never', '--projectDir', root, '--config', configPath, `-c.electronVersion=${electronVersion}`],
  join(root, 'apps/desktop'),
)
await auditPackage(root)
if (process.argv.includes('--installer')) await recordInstaller(root)
