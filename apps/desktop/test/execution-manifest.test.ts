import assert from 'node:assert/strict'
import { test } from 'node:test'
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { redundantExecutionFiles, executionAssets, executionEntries, executionFiles, executionModules, executionUnpack, executionUnpackedFiles, nativeAssets } from '../scripts/execution-manifest.ts'
import { auditExecutionResources } from '../scripts/audit-execution-resources.ts'

const desktop = fileURLToPath(new URL('../', import.meta.url))

test('one manifest describes existing worker/static sources, archive outputs and unpack rules', async () => {
  const resources = [...executionEntries, ...executionAssets, ...executionModules]
  assert.equal(new Set(executionFiles).size, executionFiles.length, 'Resource outputs must be unique')
  assert.deepEqual(
    executionFiles,
    resources.map(([, output]) => output),
  )
  await Promise.all(resources.map(([source]) => access(join(desktop, source))))
  for (const [, output, format] of executionEntries) assert.equal(executionUnpackedFiles.includes(output), format === 'cjs')
  assert.deepEqual(executionEntries.find(([, output]) => output === 'dist/csv-preview-worker.js')?.slice(1), ['dist/csv-preview-worker.js', 'esm'])
  for (const [, output, unpack] of executionAssets) assert.equal(executionUnpackedFiles.includes(output), unpack === true)
  assert.deepEqual(executionUnpack, [...executionUnpackedFiles, ...nativeAssets, 'dist/trusted-skills/**'])
  assert.ok(!executionUnpack.includes('dist/native/**'), 'Native application modules must remain inside the archive')
})

test('package audit rejects every missing declared resource and missing unpacked workers', async (context) => {
  const unpacked = await mkdtemp(join(tmpdir(), 'TwilightHarness-resource-audit-'))
  context.after(async (): Promise<void> => {
    await rm(unpacked, { recursive: true, force: true })
  })
  await Promise.all(
    executionUnpackedFiles.map(async (output): Promise<void> => {
      await mkdir(dirname(join(unpacked, output)), { recursive: true })
      await writeFile(join(unpacked, output), '')
    }),
  )
  await auditExecutionResources(executionFiles, unpacked)
  for (const output of redundantExecutionFiles) {
    await assert.rejects(auditExecutionResources([...executionFiles, output], unpacked), { message: 'Redundant worker entrypoint packaged' })
  }

  for (const output of executionFiles) {
    await assert.rejects(
      auditExecutionResources(
        executionFiles.filter((entry) => entry !== output),
        unpacked,
      ),
      { message: `Missing production resource: ${output}` },
    )
  }
  for (const output of executionUnpackedFiles) {
    const path = join(unpacked, output)
    assert.ok(path.startsWith(`${unpacked}${sep}`))
    await rm(path)
    await assert.rejects(auditExecutionResources(executionFiles, unpacked), { code: 'ENOENT' })
    await writeFile(path, '')
  }
})
