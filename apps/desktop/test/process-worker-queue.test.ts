import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ProcessOutputSchema } from '@workspace/shared/capabilities'
import { matchesSchema, parseDto } from '@workspace/shared/common'
import { processOutputChunkLimit, processOutputStyledResetMarker } from '../src/platform/process/output-ansi.ts'
import { ProcessEventSchema } from '../src/platform/process/process-protocol.ts'
import { createProcessOutputQueue, type ProcessOutputQueue, type ProcessOutputQueueEvent } from '../src/platform/process/process-output-queue.ts'

const createQueue = (maxBytes = 131072): ProcessOutputQueue => createProcessOutputQueue({ maxBytes: () => maxBytes })

const drain = (queue: ProcessOutputQueue): ProcessOutputQueueEvent[] => {
  const events: ProcessOutputQueueEvent[] = []
  while (queue.hasOutput()) {
    const event = queue.shift()
    assert.ok(event)
    assert.equal(matchesSchema(ProcessEventSchema, { type: 'output', ...event }), true)
    events.push(event)
  }
  return events
}

const textOf = (events: ProcessOutputQueueEvent[]): string => events.map((event) => event.text).join('')

test('worker output queue keeps normal ANSI output free of reset markers', () => {
  const queue = createQueue()
  const raw = '\u001b[31mred\u001b[0m plain'
  queue.receive('stdout', raw)
  const events = drain(queue)
  assert.equal(events.length, 1)
  assert.equal(events[0]!.text, raw)
  assert.equal(events[0]!.truncated, false)
  assert.equal(raw.includes('\u009c'), false)
})

test('worker output queue hides OSC payload and resets state when the opener is dropped', () => {
  const queue = createQueue()
  queue.receive('stdout', '\u001b]0;')
  for (let index = 0; index < 20; index++) queue.receive('stdout', 'SECRET_OSC_')
  queue.receive('stdout', '\u0007visible-osc-tail')
  const events = drain(queue)
  const text = textOf(events)
  assert.equal(events[0]!.text, processOutputStyledResetMarker)
  assert.equal(events[0]!.truncated, true)
  assert.equal(text.includes('SECRET_OSC'), false)
  assert.equal(text, `${processOutputStyledResetMarker}visible-osc-tail`)
  assert.equal(
    events.slice(1).every((event) => !event.truncated),
    true,
  )
})

test('worker output queue hides DCS, APC, PM and SOS payloads until ST', () => {
  for (const opener of ['\u001bP', '\u001b_', '\u001b^', '\u001bX']) {
    const queue = createQueue()
    queue.receive('stdout', opener)
    for (let index = 0; index < 20; index++) queue.receive('stdout', 'SECRET\u0007S')
    queue.receive('stdout', 'SECRET\u001b\\visible-tail')
    const events = drain(queue)
    const text = textOf(events)
    assert.equal(events[0]!.text, processOutputStyledResetMarker)
    assert.equal(events[0]!.truncated, true)
    assert.equal(text.includes('SECRET'), false)
    assert.equal(text, `${processOutputStyledResetMarker}visible-tail`)
  }
})

test('worker output queue hides CSI payload and resets after a dropped visible terminator', () => {
  const queue = createQueue()
  queue.receive('stdout', '\u001b[')
  for (let index = 0; index < 20; index++) queue.receive('stdout', '1;'.repeat(8))
  queue.receive('stdout', 'mvisible-csi-tail')
  const events = drain(queue)
  const text = textOf(events)
  assert.equal(events[0]!.text, processOutputStyledResetMarker)
  assert.equal(text.includes('1;'), false)
  assert.equal(text, `${processOutputStyledResetMarker}visible-csi-tail`)

  const droppedTerminator = createQueue()
  droppedTerminator.receive('stdout', '\u001b]0;')
  assert.equal(droppedTerminator.shift()?.text, '\u001b]0;')
  droppedTerminator.receive('stdout', '\u0007')
  for (let index = 0; index < 20; index++) droppedTerminator.receive('stdout', `line-${index}\n`)
  const resetEvents = drain(droppedTerminator)
  const resetText = textOf(resetEvents)
  assert.equal(resetEvents[0]!.text, processOutputStyledResetMarker)
  assert.equal(resetEvents[0]!.truncated, true)
  assert.equal(resetText.endsWith('line-19\n'), true)
  assert.equal(resetText.includes('\u0007'), false)
})

test('worker output queue emits one reset marker when dropped hidden output leaves the queue empty', () => {
  for (const [opener, stream] of [
    ['\u001b]0;', 'stdout'],
    ['\u001bP', 'stderr'],
  ] as const) {
    const queue = createQueue(64)
    queue.receive(stream, 'visible-prefix')
    queue.receive(stream, opener)
    for (let index = 0; index < 20; index++) queue.receive(stream, 'SECRET_PAYLOAD_')
    assert.equal(queue.hasOutput(), true)
    const events = drain(queue)
    assert.equal(events.length, 1)
    assert.equal(events[0]!.stream, stream)
    assert.equal(events[0]!.text, processOutputStyledResetMarker)
    assert.equal(events[0]!.truncated, true)
    assert.equal(events[0]!.text.length <= processOutputChunkLimit, true)
    assert.equal(matchesSchema(ProcessEventSchema, { type: 'output', ...events[0]! }), true)
    assert.equal(queue.hasOutput(), false)
    assert.equal(queue.shift(), undefined)
  }
})

test('worker output queue keeps dropping hidden continuations after an empty-queue reset marker', () => {
  const queue = createQueue(64)
  queue.receive('stdout', 'visible-prefix')
  queue.receive('stdout', '\u001b]0;')
  for (let index = 0; index < 20; index++) queue.receive('stdout', 'SECRET_PAYLOAD_')
  assert.deepEqual(
    drain(queue).map((event) => event.text),
    [processOutputStyledResetMarker],
  )
  queue.receive('stdout', 'SECRET_CONTINUATION')
  assert.equal(queue.hasOutput(), false)
  queue.receive('stdout', '\u0007visible-after-reset')
  const tail = drain(queue)
  assert.equal(textOf(tail), 'visible-after-reset')
  assert.equal(
    tail.some((event) => event.text.includes('SECRET')),
    false,
  )
})

test('worker output queue handles split ST terminators and bounds event text to the schema limit', () => {
  const queue = createQueue()
  queue.receive('stdout', '\u001bP')
  for (let index = 0; index < 20; index++) queue.receive('stdout', 'SECRET')
  queue.receive('stdout', 'SECRET\u001b')
  queue.receive('stdout', '\\visible-split-st')
  const events = drain(queue)
  assert.equal(events[0]!.text, processOutputStyledResetMarker)
  assert.equal(textOf(events), `${processOutputStyledResetMarker}visible-split-st`)

  const boundary = createQueue()
  boundary.receive('stdout', '\u001b')
  boundary.receive('stdout', `B${'x'.repeat(processOutputChunkLimit - 1)}`)
  for (let index = 0; index < 15; index++) boundary.receive('stdout', 'z')
  const boundaryEvents = drain(boundary)
  assert.equal(processOutputStyledResetMarker.length <= processOutputChunkLimit, true)
  assert.equal(
    boundaryEvents.every((event) => event.text.length <= processOutputChunkLimit),
    true,
  )
  assert.equal(boundaryEvents[0]!.text, processOutputStyledResetMarker)
  assert.equal(boundaryEvents[1]!.text, 'x'.repeat(processOutputChunkLimit - 1))
  parseDto(ProcessOutputSchema, {
    cursor: 2,
    truncated: true,
    chunks: boundaryEvents.map((event, index) => ({ sequence: index + 1, stream: event.stream, text: event.text })),
  })
})
