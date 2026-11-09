import assert from 'node:assert/strict'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { executionFiles, redundantExecutionFiles, executionUnpackedFiles } from './execution-manifest.ts'

/** Check declared worker/static outputs both in the archive inventory and at executable filesystem paths. */
export const auditExecutionResources = async (files: readonly string[], unpacked: string): Promise<void> => {
  assert.ok(!files.some((file) => redundantExecutionFiles.includes(file)), 'Redundant worker entrypoint packaged')
  for (const required of executionFiles) assert.ok(files.includes(required), `Missing production resource: ${required}`)
  await Promise.all(executionUnpackedFiles.map((required) => access(join(unpacked, required))))
}
