import assert from 'node:assert/strict'
import { test } from 'node:test'
import { markdownTarget } from '../src/workbench/markdown/markdown-target.ts'

test('Markdown destinations allow web and resource links but reject scripts, paths and credentials', (): void => {
  for (const url of ['javascript:alert(1)', 'file:///etc/passwd', '%2e%2e%2fsecret.md', 'https://user:password@example.com']) assert.equal(markdownTarget(url), null, url)
  assert.deepEqual(markdownTarget('https://example.com/文档'), { kind: 'web', value: 'https://example.com/%E6%96%87%E6%A1%A3' })
  assert.deepEqual(markdownTarget('./%E8%B5%84%E6%96%99.md'), { kind: 'resource', value: '资料.md' })
})
