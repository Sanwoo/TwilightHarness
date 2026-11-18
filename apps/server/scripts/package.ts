import { execa } from 'execa'
import { cp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const target = join(root, 'release/server')
await rm(target, { recursive: true, force: true })
await execa('pnpm', ['--filter', '@workspace/server', 'deploy', '--legacy', '--prod', '--frozen-lockfile', '--ignore-scripts', target], {
  cwd: root,
  stdio: 'inherit',
  shell: process.platform === 'win32',
})
await cp(new URL('../.env.example', import.meta.url), join(target, '.env.example'))
console.log('SERVER_PACKAGE_OK standalone health server and production dependencies')
