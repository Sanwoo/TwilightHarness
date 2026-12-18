import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { grantDirectory, resolveDirectoryGrant } from '../src/storage/local-files.ts'

test('directory grants reject directory identity drift before authorization completes', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-directory-grant-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const target = resolveDirectoryGrant(directory)
  assert.throws(() => grantDirectory(directory, { ...target, inode: `${target.inode}0` }), /Directory identity changed/)
  assert.throws(() => grantDirectory(directory, { ...target, device: `${target.device}0` }), /Directory identity changed/)
  const grant = grantDirectory(directory, target)
  assert.equal(grant.root, target.root)
  assert.equal(grant.device, target.device)
  assert.equal(grant.inode, target.inode)
  assert.equal(grant.active, true)
})
