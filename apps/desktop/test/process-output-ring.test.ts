import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import type { ChildProcess } from 'node:child_process'
import { ProcessOutputSchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { processOutputByteLimit, processOutputChunkLimit, processOutputResetMarker, processOutputStyledResetMarker } from '../src/platform/process/output-ansi.ts'
import { createProcessHandle, createProcessSession, type ProcessSessionInput } from '../src/platform/process/process-session.ts'

const createOutputSession = () => {
  const child = new EventEmitter() as unknown as ChildProcess
  const session = createProcessSession({
    context: {} as ProcessSessionInput['context'],
    id: 'process-output-test',
    launch: { pty: false } as ProcessSessionInput['launch'],
    confined: { runner: 'unrestricted', enforcement: 'none', executable: 'node', args: [] } as unknown as ProcessSessionInput['confined'],
    directory: '',
    env: {},
    child,
    signal: new AbortController().signal,
  })
  const handle = createProcessHandle(session)
  const emit = (text: string): void => {
    child.emit('message', { type: 'output', stream: 'stdout', text, truncated: false })
  }
  return { handle, emit }
}

test('process output ring trimming keeps later OSC text out of dropped payload state', () => {
  const { handle, emit } = createOutputSession()
  emit('\u001b]0;')
  for (let index = 0; index < 40; index++) emit('SECRET_OSC_'.repeat(380))
  emit('\u0007visible-osc-tail')
  const output = handle.read(0)
  const text = output.chunks.map((chunk) => chunk.text).join('')
  assert.equal(output.truncated, true)
  assert.equal(text.includes('SECRET_OSC'), false)
  assert.equal(text.startsWith('\u009c'), true)
  assert.equal(text.endsWith('visible-osc-tail'), true)
  assert.equal(output.chunks.at(-1)?.sequence, output.cursor)
})

test('process output ring trimming keeps later CSI text out of dropped parameter state', () => {
  const { handle, emit } = createOutputSession()
  emit('\u001b[')
  for (let index = 0; index < 40; index++) emit('1;'.repeat(2048))
  emit('mvisible-csi-tail')
  const output = handle.read(0)
  const text = output.chunks.map((chunk) => chunk.text).join('')
  assert.equal(output.truncated, true)
  assert.equal(text.includes('1;'), false)
  assert.equal(text.startsWith('\u009c'), true)
  assert.equal(text.endsWith('visible-csi-tail'), true)
  assert.equal(output.chunks.at(-1)?.sequence, output.cursor)
})

test('process output ring drop leaves a sequence gap and safe text after a dropped terminator', () => {
  const { handle, emit } = createOutputSession()
  emit('\u001b]0;')
  emit('\u0007')
  for (let index = 0; index < 300; index++) emit(`line-${index}\n`)
  const output = handle.read(1)
  assert.equal(output.truncated, true)
  assert.ok((output.chunks[0]?.sequence ?? 0) > 2)
  assert.equal(
    output.chunks.some((chunk) => chunk.text.includes('\u0007')),
    false,
  )
  assert.equal(
    output.chunks
      .map((chunk) => chunk.text)
      .join('')
      .includes('line-299'),
    true,
  )
})

test('process output ring leaves normal ANSI output untouched without drop markers', () => {
  const { handle, emit } = createOutputSession()
  const raw = '\u001b[31mred\u001b[0m plain'
  emit(raw)
  const output = handle.read(0)
  assert.equal(output.truncated, false)
  assert.equal(output.chunks.map((chunk) => chunk.text).join(''), raw)
  assert.equal(
    output.chunks.some((chunk) => chunk.text.includes(processOutputResetMarker)),
    false,
  )
})

test('process output ring marks the first retained chunk after ESC, intermediate and CSI states', () => {
  const cases = [
    ['\u001b', '[31mvisible-esc', 'visible-esc'],
    ['\u001b(', 'Bvisible-intermediate', 'visible-intermediate'],
    ['\u001b[', '31mvisible-csi', 'visible-csi'],
  ] as const
  for (const [prefix, continuation, visible] of cases) {
    const { handle, emit } = createOutputSession()
    emit(prefix)
    emit(continuation)
    for (let index = 0; index < 255; index++) emit('z')
    const output = parseDto(ProcessOutputSchema, handle.read(0))
    const first = output.chunks[0]!
    assert.equal(first.text, `${processOutputStyledResetMarker}${visible}`)
    assert.equal(output.truncated, true)
  }
})

test('process output ring splits ST across chunks and keeps hidden payload out of the retained tail', () => {
  const { handle, emit } = createOutputSession()
  emit('\u001bP')
  for (let index = 0; index < 254; index++) emit('S')
  emit('\u001b')
  emit('\\visible-split-st')
  const output = parseDto(ProcessOutputSchema, handle.read(0))
  const text = output.chunks.map((chunk) => chunk.text).join('')
  assert.equal(output.truncated, true)
  assert.equal(text.includes('S'), false)
  assert.equal(text, `${processOutputStyledResetMarker}visible-split-st`)
})

test('process output ring keeps replacement markers and retained bytes inside schema limits', () => {
  const { handle, emit } = createOutputSession()
  emit('\u001b')
  emit(`B${'x'.repeat(processOutputChunkLimit - 1)}`)
  for (let index = 0; index < 255; index++) emit('z')
  const output = parseDto(ProcessOutputSchema, handle.read(0))
  const first = output.chunks[0]!
  assert.equal(first.text.length <= processOutputChunkLimit, true)
  assert.equal(first.text, `${processOutputStyledResetMarker}${'x'.repeat(processOutputChunkLimit - processOutputStyledResetMarker.length)}`)
  assert.equal(
    output.chunks.every((chunk) => chunk.text.length <= processOutputChunkLimit),
    true,
  )
})

test('process output ring marks the first retained text chunk after dropping older chunks', () => {
  const { handle, emit } = createOutputSession()
  for (let index = 0; index < 257; index++) emit(`line-${index}\n`)
  const output = parseDto(ProcessOutputSchema, handle.read(0))
  assert.equal(output.truncated, true)
  assert.equal(output.chunks[0]!.sequence, 2)
  assert.equal(output.chunks[0]!.text, `${processOutputStyledResetMarker}line-1\n`)
  assert.equal(output.chunks[1]!.text, 'line-2\n')
})

test('process output ring marks a retained chunk whose hidden state ends without consuming text', () => {
  const { handle, emit } = createOutputSession()
  emit('\u001b')
  emit('\nvisible-after-esc')
  for (let index = 0; index < 255; index++) emit('z')
  const output = parseDto(ProcessOutputSchema, handle.read(0))
  assert.equal(output.truncated, true)
  assert.equal(output.chunks[0]!.sequence, 2)
  assert.equal(output.chunks[0]!.text, `${processOutputStyledResetMarker}\nvisible-after-esc`)
})

test('process output ring clips near-limit retained text at a safe boundary for the styled marker', () => {
  const { handle, emit } = createOutputSession()
  emit('\u001b')
  emit(`\n\u001b[31m${'x'.repeat(processOutputChunkLimit - 6)}`)
  for (let index = 0; index < 255; index++) emit('z')
  const output = parseDto(ProcessOutputSchema, handle.read(0))
  const first = output.chunks[0]!
  assert.equal(output.truncated, true)
  assert.equal(first.text, `${processOutputStyledResetMarker}${'x'.repeat(processOutputChunkLimit - processOutputStyledResetMarker.length - 1)}`)
  assert.equal(first.text.length <= processOutputChunkLimit, true)
  assert.equal(first.text.includes('\u001b[31'), false)
  assert.equal(
    output.chunks.every((chunk) => chunk.text.length <= processOutputChunkLimit),
    true,
  )
})

test('process output ring trims a leading chunk when the styled marker would exceed the byte limit', () => {
  const { handle, emit } = createOutputSession()
  emit('\u001b')
  emit(`B${'x'.repeat(processOutputChunkLimit - 1)}`)
  for (let index = 0; index < 15; index++) emit('x'.repeat(processOutputChunkLimit))
  const output = parseDto(ProcessOutputSchema, handle.read(0))
  const bytes = output.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0)
  assert.equal(bytes <= processOutputByteLimit, true)
  assert.equal(
    output.chunks.every((chunk) => chunk.text.length <= processOutputChunkLimit),
    true,
  )
  assert.equal(output.chunks.length, 15)
})
