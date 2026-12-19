import assert from 'node:assert/strict'
import { test } from 'node:test'
import { escapedText, existingFileAccessLines, jsonText, modelSummaryRouteText } from '../src/kernel/policy/shared.ts'

test('escapedText escapes backslashes, line controls and all unsafe Unicode control/bidi ranges', () => {
  assert.equal(escapedText('safe 中文 / ok'), 'safe 中文 / ok')
  assert.equal(escapedText('line1\nline2\r\ttab'), 'line1\\nline2\\r\\ttab')
  assert.equal(escapedText('back\\slash'), 'back\\\\slash')
  const unsafe = [0x00, 0x01, 0x1f, 0x7f, 0x85, 0x9f, 0x061c, 0x200e, 0x200f, 0x2028, 0x2029, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]
  for (const code of unsafe) {
    const char = String.fromCodePoint(code)
    const escaped = escapedText(`a${char}b`)
    assert.equal(escaped, `a\\u${code.toString(16).padStart(4, '0')}b`, `code ${code}`)
    assert.ok(!escaped.includes(char))
  }
  assert.equal(escapedText('ok\u00a0nbsp'), 'ok\u00a0nbsp')
  assert.equal(escapedText('emoji 😀'), 'emoji 😀')
})

test('jsonText serializes structured values, preserves safe newlines for pretty output and escapes unsafe Unicode', () => {
  assert.equal(jsonText({ a: 1, b: ['x'] }, 2), JSON.stringify({ a: 1, b: ['x'] }, null, 2))
  const pretty = jsonText({ line: 'a\nb' }, 2)
  assert.ok(pretty.includes('\n'))
  assert.match(pretty, /"line": "a\\nb"/)
  assert.equal(jsonText('a\u2028b'), '"a\\u2028b"')
  assert.equal(jsonText('a\u2066b'), '"a\\u2066b"')
  assert.equal(jsonText(null), 'null')
  assert.equal(jsonText(42), '42')
  assert.equal(jsonText('a\u001fb'), '"a\\u001fb"')
})

test('existingFileAccessLines formats only present grants/files and escapes untrusted paths', () => {
  assert.deepEqual(existingFileAccessLines(), [])
  assert.deepEqual(existingFileAccessLines({ activeGrants: [], files: [] }), [])
  assert.deepEqual(existingFileAccessLines({ activeGrants: [], files: ['/tmp/a\nb'] }), ['将恢复可读的已有文件快照：/tmp/a\\nb'])
  assert.deepEqual(existingFileAccessLines({ activeGrants: ['/allowed/\u202e', '/other'], files: [] }), ['将恢复可读的已有授权目录：/allowed/\\u202e、/other'])
  assert.deepEqual(existingFileAccessLines({ activeGrants: ['/g'], files: ['/f'] }), ['将恢复可读的已有授权目录：/g', '将恢复可读的已有文件快照：/f'])
})

test('modelSummaryRouteText prints escaped route fields and explicit fallbacks', () => {
  assert.equal(modelSummaryRouteText({ provider: 'openai', model: 'gpt', baseURL: 'https://api.example/v1', api: 'openai-responses' }), 'openai/gpt · https://api.example/v1（openai-responses）')
  assert.equal(modelSummaryRouteText({ provider: 'p', model: 'm' }), 'p/m · （未配置端点）（未知协议）')
  const escaped = modelSummaryRouteText({ provider: 'p\nq', model: 'm\u202e', baseURL: 'u\tv', api: 'a\u001fb' })
  assert.equal(escaped, 'p\\nq/m\\u202e · u\\tv（a\\u001fb）')
  assert.ok(!escaped.includes('\u202e'))
})
