import assert from 'node:assert/strict'
import { test } from 'node:test'
import { once } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { run, stop } from '../scripts/build-process.ts'

test('build commands preserve nonzero errors and owned child termination', async (): Promise<void> => {
  await run(process.execPath, ['-e', 'process.exit(0)'], process.cwd())
  await assert.rejects(run(process.execPath, ['-e', 'process.exit(7)'], process.cwd()), { message: `${process.execPath} failed: 7` })
  const started = Promise.withResolvers<ChildProcess>()
  const work = run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], process.cwd(), started.resolve)
  const rejected = assert.rejects(work, /failed:/u)
  const child = await started.promise
  if (!child.pid) await once(child, 'spawn')
  await stop(child)
  await rejected
  await stop(child)
})
