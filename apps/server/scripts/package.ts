import { cp, rm } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const target = join(root, 'release/server')
await rm(target, { recursive: true, force: true })
await new Promise<void>((resolve, reject): void => {
  const child = spawn('pnpm', ['--filter', '@workspace/server', 'deploy', '--legacy', '--prod', '--frozen-lockfile', '--ignore-scripts', target], {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  child.once('error', reject)
  child.once('exit', (code): void => (code === 0 ? resolve() : reject(new Error('Server staging failed'))))
})
await cp(new URL('../.env.example', import.meta.url), join(target, '.env.example'))
console.log('SERVER_PACKAGE_OK standalone health server and production dependencies')
