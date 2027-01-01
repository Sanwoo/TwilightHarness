import assert from 'node:assert/strict'
import { test } from 'node:test'
import { scanHiddenControl } from '../src/automation/jobs/job-records.ts'
import { createJobRegistry } from '../src/automation/jobs/job-registry.ts'
import type { JobHandle, JobOutcome } from '../src/automation/jobs/job-types.ts'

const owner = 'owner'
const source = { projectId: 'project', conversationId: 'conversation', taskId: 'task', taskVersion: 1, toolId: 'tool' }

const openJob = (text: string) => {
  const outcome = Promise.withResolvers<JobOutcome>()
  const registry = createJobRegistry({ record: async () => {}, notify: async () => {}, withdraw: async () => {} })
  const id = registry.start({
    owner,
    kind: 'shell',
    label: 'paging job',
    source,
    delivery: 'quiet',
    run: (handle) => {
      handle.append(text)
      return { cancel: () => {}, result: outcome.promise }
    },
  })
  return {
    registry,
    id,
    finish: async (): Promise<void> => {
      outcome.resolve({ status: 'completed' })
      await registry.flush()
      await registry.close()
    },
  }
}

test('job output pages never split UTF-8 or ANSI sequences and reassemble without loss', async () => {
  const raw = 'A\u001b[31mred\u001b[0m 😀 \u001b]0;hidden\u0007tail'
  const job = openJob(raw)
  try {
    const pages = []
    let from = 0
    for (;;) {
      const page = job.registry.readAt(job.id, owner, from, 32)
      pages.push(page)
      assert.equal(page.text.includes('\ufffd'), false)
      if (page.next >= page.job.output.total) break
      assert.ok(page.next > from, 'page must advance')
      from = page.next
    }
    assert.equal(pages.map((page) => page.text).join(''), raw)
  } finally {
    await job.finish()
  }
})

test('job output reads snap starts out of control sequences and UTF-8 code points', async () => {
  const raw = 'A\u001b[31mred\u001b[0m 😀 tail-\u001b]0;hidden\u0007done'
  const job = openJob(raw)
  try {
    const csiInside = Buffer.byteLength('A\u001b[3')
    const csiPage = job.registry.readAt(job.id, owner, csiInside, 128)
    assert.equal(csiPage.text, 'red\u001b[0m 😀 tail-\u001b]0;hidden\u0007done')
    assert.equal(csiPage.from, Buffer.byteLength('A\u001b[31m'))

    const oscInside = Buffer.byteLength('A\u001b[31mred\u001b[0m 😀 tail-\u001b]0;hid')
    const oscPage = job.registry.readAt(job.id, owner, oscInside, 128)
    assert.equal(oscPage.text, 'done')
    assert.equal(oscPage.from, Buffer.byteLength(raw) - 4)

    const emojiInside = Buffer.byteLength('A\u001b[31mred\u001b[0m ') + 1
    const emojiPage = job.registry.readAt(job.id, owner, emojiInside, 128)
    assert.equal(emojiPage.text, ' tail-\u001b]0;hidden\u0007done')
    assert.equal(emojiPage.from, Buffer.byteLength('A\u001b[31mred\u001b[0m 😀'))
  } finally {
    await job.finish()
  }
})

test('job output skips oversized control strings and keeps byte pages bounded and progressing', async () => {
  const secret = 'SECRET_PAYLOAD_'.repeat(20)
  const raw = `before\u001b]0;${secret}\u0007after`
  const job = openJob(raw)
  try {
    const first = job.registry.readAt(job.id, owner, 0, 10)
    assert.equal(first.text, 'before')
    const second = job.registry.readAt(job.id, owner, first.next, 10)
    assert.equal(second.text, 'after')
    assert.ok(second.from > first.next)
    assert.ok(second.next > second.from)
    assert.equal(`${first.text}${second.text}`.includes('SECRET_PAYLOAD'), false)
    assert.equal(second.next, Buffer.byteLength(raw))
  } finally {
    await job.finish()
  }
})

test('job output trimming never starts retained tail inside an ANSI control string', async () => {
  const prefix = 'a'.repeat(1000)
  const secret = 'S'.repeat(1000)
  const osc = `\u001b]0;${secret}\u0007`
  const tail = 'b'.repeat(261500)
  const raw = prefix + osc + tail
  const job = openJob(raw)
  try {
    const view = job.registry.get(job.id, owner)
    const earliest = Buffer.byteLength(prefix + osc)
    assert.equal(view.output.earliest, earliest)
    assert.equal(view.output.total, Buffer.byteLength(raw))
    const page = job.registry.readAt(job.id, owner, 0, 64)
    assert.equal(page.lossy, true)
    assert.equal(page.from, earliest)
    assert.equal(page.text, 'b'.repeat(64))
    assert.equal(page.text.includes('S'), false)
  } finally {
    await job.finish()
  }
})

test('job output treats UTF-8 bytes in Chinese payloads as payload for OSC/DCS boundaries', async () => {
  const payload = '东'.repeat(120)
  const osc = `\u001b]0;${payload}\u0007`
  const dcs = `\u001bP${payload}\u001b\\`
  const raw = `before${osc}after${dcs}done`
  const job = openJob(raw)
  try {
    const pages: string[] = []
    let from = 0
    for (;;) {
      const page = job.registry.readAt(job.id, owner, from, 16)
      pages.push(page.text)
      assert.equal(page.text.includes('东'), false)
      if (page.next >= page.job.output.total) break
      assert.ok(page.next > from, 'page must advance')
      from = page.next
    }
    assert.equal(pages.join(''), 'beforeafterdone')

    const oscInside = Buffer.byteLength(`before\u001b]0;东`)
    const oscPage = job.registry.readAt(job.id, owner, oscInside, 128)
    assert.equal(oscPage.text, 'after')
    assert.equal(oscPage.from, Buffer.byteLength(`before${osc}`))
    const oscNextPage = job.registry.readAt(job.id, owner, oscPage.next, 128)
    assert.equal(oscNextPage.text, 'done')
    assert.equal(oscNextPage.from, Buffer.byteLength(raw) - 4)

    const dcsInside = Buffer.byteLength(`before${osc}after\u001bP${'东'.repeat(10)}`)
    const dcsPage = job.registry.readAt(job.id, owner, dcsInside, 128)
    assert.equal(dcsPage.text, 'done')
    assert.equal(dcsPage.from, Buffer.byteLength(raw) - 4)
  } finally {
    await job.finish()
  }
})

test('job output trimming treats UTF-8 0x9c continuation bytes in OSC/DCS payloads as non-terminators', async () => {
  const payload = '东'.repeat(500)
  const prefix = 'a'.repeat(100)
  const tail = 'b'.repeat(261500)
  const osc = `\u001b]0;${payload}\u0007`
  const dcs = `\u001bP${payload}\u001b\\`
  for (const sequence of [osc, dcs]) {
    const raw = prefix + sequence + tail
    const job = openJob(raw)
    try {
      const earliest = Buffer.byteLength(prefix + sequence)
      const view = job.registry.get(job.id, owner)
      assert.equal(view.output.earliest, earliest)
      const page = job.registry.readAt(job.id, owner, 0, 64)
      assert.equal(page.lossy, true)
      assert.equal(page.from, earliest)
      assert.equal(page.text, 'b'.repeat(64))
      assert.equal(page.text.includes('东'), false)
    } finally {
      await job.finish()
    }
  }
})

const openControlledJob = () => {
  const outcome = Promise.withResolvers<JobOutcome>()
  const registry = createJobRegistry({ record: async () => {}, notify: async () => {}, withdraw: async () => {} })
  let handle: JobHandle | undefined
  const id = registry.start({
    owner,
    kind: 'shell',
    label: 'controlled job',
    source,
    delivery: 'quiet',
    run: (job) => {
      handle = job
      return { cancel: () => {}, result: outcome.promise }
    },
  })
  return {
    registry,
    id,
    append: (text: string): void => {
      handle?.append(text)
    },
    finish: async (): Promise<void> => {
      outcome.resolve({ status: 'completed' })
      await registry.flush()
      await registry.close()
    },
  }
}

test('job output preserves unterminated OSC state across trimming and appends', async () => {
  const job = openControlledJob()
  try {
    const prefix = 'A\u001b]0;'
    job.append(`${prefix}${'东'.repeat(100000)}`)
    const hiddenTotal = Buffer.byteLength(`${prefix}${'东'.repeat(100000)}`)
    const hiddenPage = job.registry.readAt(job.id, owner, 0, 64)
    assert.equal(hiddenPage.text, '')
    assert.equal(hiddenPage.from, hiddenTotal)
    assert.equal(hiddenPage.next, hiddenTotal)
    assert.equal(hiddenPage.lossy, true)

    job.append('HIDDEN_CONTINUATION')
    const continued = job.registry.readAt(job.id, owner, hiddenPage.next, 64)
    assert.equal(continued.text, '')
    assert.ok(continued.next > hiddenPage.next)

    job.append('\u0007visible-osc')
    const visible = job.registry.readAt(job.id, owner, 0, 64)
    assert.equal(visible.text, 'visible-osc')
    assert.equal(visible.text.includes('HIDDEN_CONTINUATION'), false)
    assert.equal(visible.text.includes('东'), false)
    assert.equal(visible.next, visible.job.output.total)
    assert.ok(visible.from > hiddenTotal)
  } finally {
    await job.finish()
  }
})

test('job output preserves unterminated CSI state across trimming and appends', async () => {
  const job = openControlledJob()
  try {
    job.append(`A\u001b[${'1;'.repeat(150000)}`)
    const firstTotal = job.registry.get(job.id, owner).output.total
    const hiddenPage = job.registry.readAt(job.id, owner, 0, 64)
    assert.equal(hiddenPage.text, '')
    assert.equal(hiddenPage.next, firstTotal)

    job.append('31')
    const paramsPage = job.registry.readAt(job.id, owner, hiddenPage.next, 64)
    assert.equal(paramsPage.text, '')
    assert.ok(paramsPage.next > hiddenPage.next)

    job.append('mvisible-csi')
    const visible = job.registry.readAt(job.id, owner, 0, 64)
    assert.equal(visible.text, 'visible-csi')
    assert.equal(visible.text.includes('1;'), false)
    assert.equal(visible.next, visible.job.output.total)
    assert.ok(visible.from > firstTotal)
  } finally {
    await job.finish()
  }
})

test('job output keeps DCS hidden across BEL and split ST terminators between appends', async () => {
  const job = openControlledJob()
  try {
    job.append(`A\u001bP${'D'.repeat(300000)}`)
    const hiddenTotal = job.registry.get(job.id, owner).output.total
    job.append('\u0007still-hidden')
    const beforeTerminator = job.registry.readAt(job.id, owner, 0, 64)
    assert.equal(beforeTerminator.text, '')
    assert.equal(beforeTerminator.text.includes('still-hidden'), false)

    job.append('\u001b')
    const split = job.registry.readAt(job.id, owner, beforeTerminator.next, 64)
    assert.equal(split.text, '')
    assert.ok(split.next > beforeTerminator.next)

    job.append('\\visible-dcs')
    const visible = job.registry.readAt(job.id, owner, 0, 64)
    assert.equal(visible.text, 'visible-dcs')
    assert.equal(visible.text.includes('still-hidden'), false)
    assert.equal(visible.next, visible.job.output.total)
    assert.ok(visible.from > hiddenTotal)
  } finally {
    await job.finish()
  }
})

test('job output hides APC, PM and SOS control strings until ST', async () => {
  const sequences = [
    ['\u001b_', '\u001b\\'],
    ['\u001b^', '\u001b\\'],
    ['\u001bX', '\u009c'],
    ['\u0090', '\u009c'],
    ['\u0098', '\u009c'],
    ['\u009e', '\u001b\\'],
    ['\u009f', '\u009c'],
  ] as const
  for (const [open, close] of sequences) {
    const job = openJob(`before${open}HIDDEN\u0007STILL_HIDDEN${close}after`)
    try {
      const pages: string[] = []
      let from = 0
      for (;;) {
        const page = job.registry.readAt(job.id, owner, from, 12)
        pages.push(page.text)
        assert.equal(page.text.includes('HIDDEN'), false)
        if (page.next >= page.job.output.total) break
        assert.ok(page.next > from, 'page must advance')
        from = page.next
      }
      assert.equal(pages.join(''), 'beforeafter')
    } finally {
      await job.finish()
    }
  }
})

test('hidden control scanner enters CSI and string states from ESC openers split at a buffer boundary', () => {
  const cases = [
    { bytes: '[31mvisible', index: 4, suffix: 'visible' },
    { bytes: ']0;SECRET\u0007visible', index: Buffer.byteLength(']0;SECRET\u0007'), suffix: 'visible' },
    { bytes: 'PSECRET\u001b\\visible', index: Buffer.byteLength('PSECRET\u001b\\'), suffix: 'visible' },
    { bytes: '_SECRET\u001b\\visible', index: Buffer.byteLength('_SECRET\u001b\\'), suffix: 'visible' },
    { bytes: '^SECRET\u001b\\visible', index: Buffer.byteLength('^SECRET\u001b\\'), suffix: 'visible' },
    { bytes: 'XSECRET\u001b\\visible', index: Buffer.byteLength('XSECRET\u001b\\'), suffix: 'visible' },
  ]
  for (const item of cases) {
    const buffer = Buffer.from(item.bytes)
    const scanned = scanHiddenControl({ mode: 'esc' }, buffer)
    assert.equal(scanned.state, null)
    assert.equal(scanned.index, item.index)
    assert.equal(buffer.subarray(scanned.index).toString('utf8'), item.suffix)
  }
})

test('job output trims and pages adversarial ANSI and C2 inputs within a linear scan budget', async () => {
  const stress = async (raw: string): Promise<void> => {
    const job = openJob(raw)
    let finished = false
    const finish = async (): Promise<void> => {
      if (finished) return
      finished = true
      await job.finish()
    }
    try {
      const total = Buffer.byteLength(raw)
      const started = performance.now()
      for (let index = 0; index < 6; index++) {
        const page = job.registry.readAt(job.id, owner, total - 64, 64)
        assert.equal(page.text.includes('\ufffd'), false)
        assert.ok(page.next > total - 64)
      }
      const full = job.registry.read(job.id, owner)
      assert.ok(full.next > 0)
      await finish()
      const elapsed = performance.now() - started
      assert.ok(elapsed < 5000, `expected bounded scanning, took ${elapsed}ms`)
    } finally {
      await finish()
    }
  }
  await stress('\u001b[31mA'.repeat(43690))
  await stress('\u0080'.repeat(131072))
})
