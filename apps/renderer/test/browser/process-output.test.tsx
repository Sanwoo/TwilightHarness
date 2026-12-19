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
