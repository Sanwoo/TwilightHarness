import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, writeFile, readFile, access, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createFilePreviewRuntime } from '../src/resources/preview/file-preview-runtime.ts'

test('preview LRU promotes reads, awaits eviction cleanup and rechecks authority on cached files', async (): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'preview-cache-test-'))
  const converter = join(directory, 'converter.mjs')
  const log = join(directory, 'outputs.jsonl')
  // Control only the external converter; exercise the real child process, cache and filesystem lifecycle.
  await writeFile(
    converter,
    `import { writeFile, appendFile } from 'node:fs/promises';
const output = process.argv[process.argv.indexOf('--output') + 1];
await writeFile(output, '%PDF-1.7\\n%%EOF');
await appendFile(${JSON.stringify(log)}, JSON.stringify(output) + '\\n');
console.log(JSON.stringify({ missingFonts: [] }));`,
  )
  const runtime = createFilePreviewRuntime({ resolve: async () => ({ node: process.execPath, python: process.execPath, pnpm: '', pythonPackages: '', office: converter }) })
  let checks = 0
  const read = (version: number): ReturnType<typeof runtime.read> =>
    runtime.read(
      { bytes: Buffer.from('document'), version: String(version) },
      'document.docx',
      'session',
      () => {
        checks++
      },
      new AbortController().signal,
    )
  const outputs = async (): Promise<string[]> =>
    (await readFile(log, 'utf8'))
      .trim()
      .split('\n')
      .map((line): string => JSON.parse(line))
  try {
    for (let version = 0; version < 8; version++) await read(version)
    const initial = await outputs()
    const before = checks
    await read(0)
    assert.equal(checks - before, 2, 'cached reads must check authority before and after reading')
    await read(8)
    assert.equal((await outputs()).length, 9)
    await access(initial[0]!)
    await assert.rejects(access(dirname(initial[1]!)), { code: 'ENOENT' })
    await assert.rejects(
      runtime.read(
        { bytes: Buffer.from('document'), version: '0' },
        'document.docx',
        'session',
        () => {
          throw new Error('revoked')
        },
        new AbortController().signal,
      ),
      /revoked/,
    )
    await read(1)
    assert.equal((await outputs()).length, 10, 'evicted output must be converted again')
    await runtime.close()
    for (const output of await outputs()) await assert.rejects(access(dirname(output)), { code: 'ENOENT' })
    await assert.rejects(read(0), { name: 'AbortError' })
  } finally {
    await runtime.close()
    await rm(directory, { recursive: true, force: true })
  }
})
