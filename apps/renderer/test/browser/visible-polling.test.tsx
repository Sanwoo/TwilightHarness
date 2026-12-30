import { useEffect, useState, type ReactElement } from 'react'
import { flushSync } from 'react-dom'
import { expect, test } from 'vitest'
import { useVisiblePolling } from '../../src/hooks/use-visible-polling.ts'
import { mountBrowserTest, settleBrowserTest } from './fixture.tsx'

const Polling = ({ enabled = true, read, accept, fail }: { enabled?: boolean; read: () => Promise<string>; accept: (value: string) => void; fail: (error: unknown) => void }): ReactElement => {
  useVisiblePolling('polling-test', null, read, accept, fail, enabled)
  return <div />
}

test('visible polling routes accept failures to fail', async (): Promise<void> => {
  const fixture = mountBrowserTest()
  const failures: unknown[] = []
  let reads = 0
  try {
    await settleBrowserTest(() => {
      fixture.root.render(
        <Polling
          read={async () => {
            reads++
            return 'value'
          }}
          accept={(): void => {
            throw new Error('accept failed')
          }}
          fail={(error): void => {
            failures.push(error)
          }}
        />,
      )
    })
    expect(reads).toBe(1)
    expect(failures).toHaveLength(1)
    expect((failures[0] as Error).message).toBe('accept failed')
  } finally {
    await fixture.dispose()
  }
})

test('visible polling routes read failures to fail', async (): Promise<void> => {
  const fixture = mountBrowserTest()
  const failures: unknown[] = []
  try {
    await settleBrowserTest(() => {
      fixture.root.render(
        <Polling
          read={async () => {
            throw new Error('read failed')
          }}
          accept={(): void => {}}
          fail={(error): void => {
            failures.push(error)
          }}
        />,
      )
    })
    expect(failures).toHaveLength(1)
    expect((failures[0] as Error).message).toBe('read failed')
  } finally {
    await fixture.dispose()
  }
})

test('visible polling does not start a read when cleaned up before its microtask', async (): Promise<void> => {
  const fixture = mountBrowserTest()
  let reads = 0
  let started = 0
  const CleanupRace = (): ReactElement => {
    const [enabled, setEnabled] = useState(true)
    useVisiblePolling(
      'polling-cleanup',
      null,
      async () => {
        reads++
        return 'value'
      },
      (): void => {},
      (): void => {},
      enabled,
    )
    useEffect((): void => {
      started++
      queueMicrotask((): void => {
        flushSync((): void => setEnabled(false))
      })
    }, [])
    return <div />
  }
  try {
    await settleBrowserTest(() => fixture.root.render(<CleanupRace />))
    expect(started).toBe(1)
    expect(reads).toBe(0)
  } finally {
    await fixture.dispose()
  }
})
