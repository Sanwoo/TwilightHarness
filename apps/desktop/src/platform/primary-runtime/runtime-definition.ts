import { createHash } from 'node:crypto'
import { join } from 'node:path'
import lock from './lock.json' with { type: 'json' }
import supply from './supply-lock.json' with { type: 'json' }

export { lock, supply }
export type RuntimeTarget = keyof typeof lock.targets
export const runtimeTarget = (platform: string, arch: string): RuntimeTarget | undefined => {
  const target = `${platform === 'darwin' ? 'mac' : platform === 'win32' ? 'win' : platform}-${arch}`
  return Object.hasOwn(lock.targets, target) ? (target as RuntimeTarget) : undefined
}

export const runtimeVersions = { node: lock.nodeVersion, pnpm: supply.pnpm, python: lock.pythonVersion, office: supply.office }
export const runtimeLockDigest = createHash('sha256')
  .update(JSON.stringify({ format: 2, lock, supply }))
  .digest('hex')

export interface RuntimePaths {
  node: string
  /** JavaScript entry; invoke through node. */
  pnpm: string
  python: string
  pythonPackages: string
  /** JavaScript entry; invoke through node. */
  office: string
}

export const runtimePaths = (root: string, platform: string): RuntimePaths => ({
  node: join(root, 'dependencies/node/bin', platform === 'win32' ? 'node.exe' : 'node'),
  pnpm: join(root, 'dependencies/pnpm/bin/pnpm.mjs'),
  python: join(root, 'dependencies/python', ...(platform === 'win32' ? ['python.exe'] : ['bin/python3.12'])),
  pythonPackages: join(root, 'dependencies/python', ...(platform === 'win32' ? ['Lib'] : ['lib/python3.12']), 'site-packages'),
  office: join(root, 'dependencies/office/node_modules/@deepseek-ai/libreoffice-kit/lib/cli.js'),
})
