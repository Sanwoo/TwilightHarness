import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'

const root = process.cwd()
const directories = [root]
if (!process.argv.includes('--package')) {
  for (const group of ['apps', 'packages', 'turbo']) {
    const parent = join(root, group)
    if (!existsSync(parent)) continue
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      const directory = join(parent, entry.name)
      if (entry.isDirectory() && existsSync(join(directory, 'package.json'))) directories.push(directory)
    }
  }
}

// Remove only rebuildable workspace output; dependencies require the explicit --dependencies flag.
for (const directory of directories)
  for (const name of ['dist', '.turbo', ...(process.argv.includes('--dependencies') ? ['node_modules'] : [])]) rmSync(join(directory, name), { recursive: true, force: true })
