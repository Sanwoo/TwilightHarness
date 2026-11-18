import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('Windows restricted-token pipes, read-only authorization and inherited Job cleanup remain usable', { skip: process.platform !== 'win32' }, async (): Promise<void> => {
  const { AclSandbox } = await import('../src/platform/sandbox/windows/index.ts')
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-windows-'))
  const path = join(directory, 'source.txt')
  const sandbox = new AclSandbox({ writableDirs: [directory], mode: 'read-only' })
  try {
    await writeFile(path, 'authorized read')
    await sandbox.init()
    const child = sandbox.spawn({
      command: process.execPath,
      args: [
        '-e',
        `const fs=require('node:fs'); const path=process.argv[1]; process.stdout.write(fs.readFileSync(path,'utf8')); try { fs.writeFileSync(path,'denied'); process.exitCode=1 } catch { process.stderr.write('write denied') }`,
        path,
      ],
      cwd: directory,
    })
    const result = await child.wait()
    assert.equal(result.exitCode, 0)
    assert.equal(result.stdout.toString(), 'authorized read')
    assert.equal(result.stderr.toString(), 'write denied')
    assert.equal(await readFile(path, 'utf8'), 'authorized read')
    const inherited = sandbox.spawn({ command: process.execPath, args: ['-e', 'process.exit(7)'], cwd: directory, stdio: 'inherit' })
    assert.equal((await inherited.wait()).exitCode, 7, 'the inherited restricted-token Job exits and closes its handle')
  } finally {
    sandbox.dispose()
    await rm(directory, { recursive: true, force: true })
  }
})
