import { act } from 'react'
import { expect, test } from 'vitest'
import type { ProcessOutput } from '@workspace/shared/capabilities'
import { ReadingVisibility } from '../../src/hooks/reading-visibility.ts'
import { ProcessOutputView } from '../../src/workbench/resources/process-output.tsx'
import { mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'optimizations', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }
const pause = async (milliseconds: number): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, milliseconds))
  })
}

test('hidden process output discards late chunks and resumes from its last accepted cursor', async () => {
  const late = Promise.withResolvers<ProcessOutput>()
  const cursors: number[] = []
  const fixture = mountBrowserTest({
    getProcessOutput: async ({ cursor }) => {
      cursors.push(cursor)
      if (cursors.length === 2) return late.promise
      return { cursor: cursor + 1, truncated: false, chunks: [{ sequence: cursor + 1, stream: 'stdout', text: `${cursor + 1}\n` }] }
    },
  })
  const render = (visible: boolean): void =>
    fixture.root.render(
      <ReadingVisibility value={visible}>
        <ProcessOutputView input={{ ...scope, taskVersion: 1, toolId: 'shell' }} />
      </ReadingVisibility>,
    )
  try {
    await settleBrowserTest(() => render(true))
    await expect.poll(() => cursors.slice()).toEqual([0, 1])
    await settleBrowserTest(() => render(false))
    await settleBrowserTest(() => late.resolve({ cursor: 2, truncated: false, chunks: [{ sequence: 2, stream: 'stdout', text: 'stale' }] }))
    await pause(450)
    expect(cursors).toEqual([0, 1])
    expect(fixture.container.querySelector('pre')?.textContent).toBe('1\n')
    await settleBrowserTest(() => render(true))
    expect(cursors).toEqual([0, 1, 1])
    expect(fixture.container.querySelector('pre')?.textContent).toBe('1\n2\n')
  } finally {
    await fixture.dispose()
  }
})

test('ProcessOutput resets a stuck OSC state when polling skips dropped chunks', async () => {
  let reads = 0
  const fixture = mountBrowserTest({
    getProcessOutput: async () => {
      reads += 1
      if (reads === 1) return { cursor: 1, truncated: false, chunks: [{ sequence: 1, stream: 'stdout', text: 'head\u001b]0;SECRET_OSC_GAP' }] }
      if (reads === 2) return { cursor: 5, truncated: true, chunks: [{ sequence: 5, stream: 'stdout', text: 'visible-after-osc-gap' }] }
      return { cursor: 5, truncated: true, chunks: [] }
    },
  })
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <ReadingVisibility value>
          <ProcessOutputView input={{ ...scope, taskVersion: 1, toolId: 'shell' }} />
        </ReadingVisibility>,
      ),
    )
    const output = () => fixture.container.querySelector<HTMLElement>('pre')?.textContent ?? ''
    await expect.poll(() => output(), { timeout: 3000 }).toContain('visible-after-osc-gap')
    expect(output()).not.toContain('SECRET_OSC_GAP')
    expect(output()).not.toContain('\u001b')
  } finally {
    await fixture.dispose()
  }
})

test('ProcessOutput resets a stuck CSI state when polling skips dropped chunks', async () => {
  let reads = 0
  const fixture = mountBrowserTest({
    getProcessOutput: async () => {
      reads += 1
      if (reads === 1) return { cursor: 1, truncated: false, chunks: [{ sequence: 1, stream: 'stdout', text: 'head\u001b[31' }] }
      if (reads === 2) return { cursor: 5, truncated: true, chunks: [{ sequence: 5, stream: 'stdout', text: 'visible-after-csi-gap' }] }
      return { cursor: 5, truncated: true, chunks: [] }
    },
  })
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <ReadingVisibility value>
          <ProcessOutputView input={{ ...scope, taskVersion: 1, toolId: 'shell' }} />
        </ReadingVisibility>,
      ),
    )
    const output = () => fixture.container.querySelector<HTMLElement>('pre')?.textContent ?? ''
    await expect.poll(() => output(), { timeout: 3000 }).toContain('visible-after-csi-gap')
    expect(output()).not.toContain('\u001b')
  } finally {
    await fixture.dispose()
  }
})

test('ProcessOutput exits an open control string when the main process prepends a reset marker', async () => {
  let reads = 0
  const fixture = mountBrowserTest({
    getProcessOutput: async () => {
      reads += 1
      if (reads === 1) return { cursor: 1, truncated: false, chunks: [{ sequence: 1, stream: 'stdout', text: 'head\u001b]0;SECRET_RESET' }] }
      if (reads === 2) return { cursor: 2, truncated: true, chunks: [{ sequence: 2, stream: 'stdout', text: '\u009cvisible-after-reset' }] }
      return { cursor: 2, truncated: true, chunks: [] }
    },
  })
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <ReadingVisibility value>
          <ProcessOutputView input={{ ...scope, taskVersion: 1, toolId: 'shell' }} />
        </ReadingVisibility>,
      ),
    )
    const output = () => fixture.container.querySelector<HTMLElement>('pre')?.textContent ?? ''
    await expect.poll(() => output(), { timeout: 3000 }).toContain('visible-after-reset')
    expect(output()).not.toContain('SECRET_RESET')
    expect(output()).not.toContain('\u001b')
  } finally {
    await fixture.dispose()
  }
})

const styledSpanFor = (container: HTMLElement, text: string): HTMLElement | undefined =>
  [...container.querySelectorAll<HTMLElement>('span')].find((span) => span.textContent === text && span.children.length === 0)

test('ProcessOutput resets accumulated styles on a sequence gap and on a worker reset marker', async () => {
  let gapReads = 0
  const gapFixture = mountBrowserTest({
    getProcessOutput: async () => {
      gapReads += 1
      if (gapReads === 1) return { cursor: 1, truncated: false, chunks: [{ sequence: 1, stream: 'stdout', text: '\u001b[31mred' }] }
      if (gapReads === 2) return { cursor: 5, truncated: true, chunks: [{ sequence: 5, stream: 'stdout', text: 'plain' }] }
      return { cursor: 5, truncated: true, chunks: [] }
    },
  })
  try {
    await settleBrowserTest(() =>
      gapFixture.root.render(
        <ReadingVisibility value>
          <ProcessOutputView input={{ ...scope, taskVersion: 1, toolId: 'shell' }} />
        </ReadingVisibility>,
      ),
    )
    await expect.poll(() => gapFixture.container.querySelector<HTMLElement>('pre')?.textContent, { timeout: 3000 }).toContain('plain')
    expect(styledSpanFor(gapFixture.container, 'red')?.style.color).toContain('--ansi-red')
    expect(styledSpanFor(gapFixture.container, 'plain')?.style.color).toBe('')
  } finally {
    await gapFixture.dispose()
  }

  let markerReads = 0
  const markerFixture = mountBrowserTest({
    getProcessOutput: async () => {
      markerReads += 1
      if (markerReads === 1) return { cursor: 1, truncated: false, chunks: [{ sequence: 1, stream: 'stdout', text: '\u001b[31mred' }] }
      if (markerReads === 2)
        return {
          cursor: 3,
          truncated: true,
          chunks: [
            { sequence: 2, stream: 'stdout', text: '\u009c\u001b[0m' },
            { sequence: 3, stream: 'stdout', text: 'plain' },
          ],
        }
      return { cursor: 3, truncated: true, chunks: [] }
    },
  })
  try {
    await settleBrowserTest(() =>
      markerFixture.root.render(
        <ReadingVisibility value>
          <ProcessOutputView input={{ ...scope, taskVersion: 1, toolId: 'shell' }} />
        </ReadingVisibility>,
      ),
    )
    await expect.poll(() => markerFixture.container.querySelector<HTMLElement>('pre')?.textContent, { timeout: 3000 }).toContain('plain')
    expect(styledSpanFor(markerFixture.container, 'red')?.style.color).toContain('--ansi-red')
    expect(styledSpanFor(markerFixture.container, 'plain')?.style.color).toBe('')
  } finally {
    await markerFixture.dispose()
  }
})
