import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import type { WorkspaceTarget } from '@workspace/shared'
import { searchWorkspace } from '../src/resources/workspace/workspace-search.ts'

test('glob preserves hidden files, recursive matching, classes, alternatives, escapes and invalid-pattern errors', async (): Promise<void> => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'TwilightHarness-glob-')))
  const target = (path: string): WorkspaceTarget => ({ id: path, path, displayPath: path, grantId: 'grant' })
  try {
    mkdirSync(join(directory, 'nested'))
    for (const name of ['.env', 'a.ts', 'b.js', 'star*.txt', 'nested/.hidden.ts', 'nested/c.ts']) writeFileSync(join(directory, name), 'text')
    const search = async (pattern: string): Promise<string[]> => {
      const result = await searchWorkspace(
        'glob',
        { pattern },
        directory,
        target(directory),
        target,
        (file) => assert.ok(!relative(directory, file.path).startsWith('..')),
        new AbortController().signal,
      )
      return result.files.map((file) => file.path).sort()
    }
    assert.deepEqual(await search('**/*'), ['.env', 'a.ts', 'b.js', 'nested/.hidden.ts', 'nested/c.ts', 'star*.txt'])
    assert.deepEqual(await search('*.{ts,js}'), ['a.ts', 'b.js', 'nested/.hidden.ts', 'nested/c.ts'])
    assert.deepEqual(await search('[ab].?s'), ['a.ts', 'b.js'])
    assert.deepEqual(await search('star\\*.txt'), ['star*.txt'])
    assert.deepEqual(await search('{a.ts}'), ['a.ts'])
    assert.deepEqual(await search('nested//c.ts'), [])
    for (const pattern of ['[', '{a,b', 'trailing\\', '!*.ts']) await assert.rejects(search(pattern), { code: 'SEARCH_INVALID_PATTERN' })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
