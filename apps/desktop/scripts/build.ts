import { run } from './build-process.ts'
import { rm } from 'node:fs/promises'
import { desktopBuildSteps } from './build-steps.ts'

// Retired sources must not survive into a packaged build.
await rm(new URL('../dist/', import.meta.url), { recursive: true, force: true })

for (const step of desktopBuildSteps({ development: false, native: true })) await run(step.command, step.args, process.cwd())
