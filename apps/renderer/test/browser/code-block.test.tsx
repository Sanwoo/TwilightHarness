import { act } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import type { JobListRequest, JobView } from '@workspace/shared/capabilities'
import { CodeBlock, CodeBlockCopyButton, CodeBlockLine } from '@workspace/ui/components/code-block'
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceLine, TraceTitle } from '@workspace/ui/components/trace'
import { ScheduleCommandOutput } from '../../src/automation/schedule-command-output.tsx'
import { JobDirectorySection } from '../../src/automation/jobs-panel-entries.tsx'
import { SafeMarkdown } from '../../src/workbench/markdown/safe-markdown.tsx'
import { DiffCodeBlock, HighlightedCodeBlock, PlainCodeBlock, diffDisplayCharLimit, diffDisplayLineLimit } from '../../src/workbench/markdown/code-block-view.tsx'
import { highlightLimit, resetCodeHighlighter, type HighlightedLine } from '../../src/workbench/markdown/code-highlighter.ts'
import { ansiInputLimit, ansiSegmentLimit, createAnsiStreamState, parseAnsi, pushAnsiStream, truncateAnsiTail } from '../../src/workbench/resources/ansi-parse.ts'
import { AnsiText } from '../../src/workbench/resources/ansi-text.tsx'
import { ProcessOutputView } from '../../src/workbench/resources/process-output.tsx'
import { PtcResultCard } from '../../src/workbench/resources/ptc-result.tsx'
import { ReadingVisibility } from '../../src/hooks/reading-visibility.ts'
import { mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const highlighterState = vi.hoisted(() => ({
  mode: 'real' as 'real' | 'fail' | 'defer',
  calls: 0,
  deferred: [] as Array<(value: HighlightedLine[]) => void>,
}))

vi.mock('../../src/workbench/markdown/code-highlighter.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/workbench/markdown/code-highlighter.ts')>()
  return {
    ...actual,
    highlightCode: async (source: string, language: string): Promise<HighlightedLine[] | null> => {
      highlighterState.calls++
      if (highlighterState.mode === 'fail') throw new Error('simulated grammar failure')
      if (highlighterState.mode === 'defer') {
        return new Promise<HighlightedLine[]>((resolve) => {
          highlighterState.deferred.push(resolve)
        })
      }
      return actual.highlightCode(source, language)
    },
  }
})

afterEach(() => {
  highlighterState.mode = 'real'
  highlighterState.calls = 0
  highlighterState.deferred = []
  resetCodeHighlighter()
})

const tokenSpans = (container: HTMLElement): HTMLElement[] => [...container.querySelectorAll<HTMLElement>('.code-block-content span[style]')]

const hasLoneSurrogate = (value: string): boolean =>
  Array.from(value).some((character) => {
    const code = character.codePointAt(0) ?? 0
    return code >= 0xd800 && code <= 0xdfff
  })

const hasTerminalOrBidiControl = (value: string): boolean =>
  Array.from(value).some((character) => {
    const code = character.codePointAt(0) ?? 0
    return code === 0x1b || (code >= 0x80 && code <= 0x9f) || code === 0x061c || code === 0x200e || code === 0x200f || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)
  })

const waitForTokens = async (container: HTMLElement): Promise<void> => {
  await expect.poll(() => tokenSpans(container).length, { timeout: 5000 }).toBeGreaterThan(0)
}

test('streaming markdown waits for fencing to settle before highlighting and keeps plain text meanwhile', async () => {
  const fixture = mountBrowserTest()
  const source = '```ts\nconst answer: number = 42\n```'
  try {
    await settleBrowserTest(() => fixture.root.render(<SafeMarkdown text={source} pending />))
    expect(fixture.container.querySelector('.code-block-content')?.textContent).toBe('const answer: number = 42')
    expect(tokenSpans(fixture.container)).toHaveLength(0)
    await settleBrowserTest(() => fixture.root.render(<SafeMarkdown text={source} pending={false} />))
    await waitForTokens(fixture.container)
    expect(tokenSpans(fixture.container).some((span) => span.style.color.startsWith('var('))).toBe(true)
    expect(fixture.container.querySelector('[data-slot="code-block-title"]')?.textContent).toBe('ts')
  } finally {
    await fixture.dispose()
  }
})

test('copy and line numbers keep the original source including blank lines', async () => {
  const copied: string[] = []
  const fixture = mountBrowserTest({
    copyMessage: async ({ text }) => {
      copied.push(text)
    },
  })
  const source = 'line one\n\nline three'
  try {
    await settleBrowserTest(() => fixture.root.render(<HighlightedCodeBlock source={source} language="text" lineNumbers lineNumberStart={3} copyable highlight={false} />))
    const numbers = [...fixture.container.querySelectorAll<HTMLElement>('[data-slot="code-block-line-number"]')]
    expect(numbers.map((node) => node.getAttribute('data-line-number'))).toEqual(['4', '5', '6'])
    numbers.forEach((node) => expect(node.getAttribute('aria-hidden')).toBe('true'))
    const content = fixture.container.querySelector('.code-block-content')!
    expect(content.textContent).not.toContain('4')
    await act(async () => {
      await userEvent.click(page.getByRole('button', { name: '复制代码', exact: true }))
    })
    await expect.poll(() => copied).toEqual([source])
    expect(fixture.container.textContent).toContain('已复制')
  } finally {
    await fixture.dispose()
  }
})

test('wrap and copy controls expose pressed state and expose keyboard-focusable content', async () => {
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() => fixture.root.render(<HighlightedCodeBlock source="const longValue = 'abcdefghijklmnopqrstuvwxyz'" language="text" highlight={false} />))
    const content = fixture.container.querySelector<HTMLElement>('.code-block-content')!
    expect(content.tabIndex).toBe(0)
    expect(content.getAttribute('aria-label')).toBe('text 代码')
    const wrap = page.getByRole('button', { name: '代码自动换行', exact: true }).element() as HTMLButtonElement
    expect(wrap.getAttribute('aria-pressed')).toBe('false')
    expect(fixture.container.querySelector('[data-code-wrap]')?.getAttribute('data-code-wrap')).toBe('false')
    await act(async () => {
      await userEvent.click(wrap)
    })
    expect(wrap.getAttribute('aria-pressed')).toBe('true')
    expect(fixture.container.querySelector('[data-code-wrap]')?.getAttribute('data-code-wrap')).toBe('true')
    expect(content.getAttribute('data-wrap')).toBe('true')
  } finally {
    await fixture.dispose()
  }
})

test('unknown languages and oversized sources stay complete plain text without claiming a highlight failure', async () => {
  const fixture = mountBrowserTest()
  const huge = `${'x'.repeat(highlightLimit + 10)}\nend`
  try {
    await settleBrowserTest(() => fixture.root.render(<HighlightedCodeBlock source="plain" language="not-a-real-language" highlight={false} />))
    expect(fixture.container.querySelector('.code-block-content')?.textContent).toBe('plain')
    expect(fixture.container.querySelector('[data-slot="code-block-footer"]')).toBeNull()
    await settleBrowserTest(() => fixture.root.render(<HighlightedCodeBlock source={huge} language="typescript" copyable={false} highlight={false} />))
    expect(fixture.container.querySelector('[data-slot="code-block-footer"]')).toBeNull()
    await settleBrowserTest(() => fixture.root.render(<HighlightedCodeBlock source={huge} language="typescript" copyable={false} pending />))
    expect(fixture.container.querySelector('[data-slot="code-block-footer"]')).toBeNull()
    await settleBrowserTest(() => fixture.root.render(<HighlightedCodeBlock source={huge} language="typescript" copyable={false} />))
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('长代码以纯文本显示，内容完整保留。')
    expect(tokenSpans(fixture.container)).toHaveLength(0)
    expect(fixture.container.querySelector('.code-block-content')?.textContent).toContain(`${'x'.repeat(highlightLimit + 10)}\nend`)
  } finally {
    await fixture.dispose()
  }
})

test('highlight loading failure falls back to source and retries on demand', async () => {
  const fixture = mountBrowserTest()
  try {
    highlighterState.mode = 'fail'
    await settleBrowserTest(() => fixture.root.render(<HighlightedCodeBlock source="const x = 1" language="typescript" />))
    await expect.element(page.getByText(/代码高亮加载失败/)).toBeVisible()
    expect(fixture.container.textContent).toContain('代码高亮加载失败，已保留源码。')
    expect(fixture.container.querySelector('.code-block-content')?.textContent).toBe('const x = 1')
    const callsBeforeRetry = highlighterState.calls
    highlighterState.mode = 'real'
    await act(async () => {
      await userEvent.click(page.getByRole('button', { name: '重试高亮', exact: true }))
    })
    await waitForTokens(fixture.container)
    expect(highlighterState.calls).toBeGreaterThan(callsBeforeRetry)
    expect(fixture.container.textContent).not.toContain('代码高亮加载失败，已保留源码。')
  } finally {
    await fixture.dispose()
  }
})

test('late async highlight results neither overwrite newer source nor update unmounted blocks', async () => {
  const fixture = mountBrowserTest()
  try {
    highlighterState.mode = 'defer'
    await settleBrowserTest(() => fixture.root.render(<HighlightedCodeBlock source="const stale = 1" language="typescript" />))
    await expect.poll(() => highlighterState.deferred.length).toBe(1)
    highlighterState.mode = 'real'
    await settleBrowserTest(() => fixture.root.render(<HighlightedCodeBlock source="const fresh = 2" language="typescript" />))
    await waitForTokens(fixture.container)
    expect(fixture.container.querySelector('.code-block-content')?.textContent).toBe('const fresh = 2')
    await settleBrowserTest(() => highlighterState.deferred[0]!([[{ content: 'STALE_TOKEN', color: 'red', fontStyle: 0 }]]))
    expect(fixture.container.querySelector('.code-block-content')?.textContent).toBe('const fresh = 2')
    expect(fixture.container.textContent).not.toContain('STALE_TOKEN')
    highlighterState.mode = 'defer'
    await settleBrowserTest(() => fixture.root.render(<HighlightedCodeBlock source="const beforeUnmount = 3" language="typescript" />))
    await expect.poll(() => highlighterState.deferred.length).toBe(2)
    await settleBrowserTest(() => fixture.root.render(<div />))
    await settleBrowserTest(() => highlighterState.deferred[1]!([[{ content: 'AFTER_UNMOUNT', color: 'red', fontStyle: 0 }]]))
    expect(fixture.container.textContent).toBe('')
  } finally {
    await fixture.dispose()
  }
})

test('ANSI output renders safe SGR styling while stripping OSC hyperlinks, non-SGR controls and raw HTML', async () => {
  const dangerous = '\u001b]8;;https://evil.invalid\u0007链接文字\u001b]8;;\u0007 \u001b[31;1mred\u001b[0m <img src=x onerror=alert(1)> \u001b[2Jclear \u001b[3mitalic\u001b[23m'
  const fixture = mountBrowserTest({
    getProcessOutput: async () => ({
      cursor: 1,
      truncated: false,
      chunks: [{ sequence: 1, stream: 'stdout', text: dangerous }],
    }),
  })
  try {
    const segments = parseAnsi(dangerous)
    expect(segments.some((segment) => segment.text.includes('\u001b'))).toBe(false)
    await settleBrowserTest(() =>
      fixture.root.render(
        <ReadingVisibility value>
          <ProcessOutputView input={{ scopeId: 'ansi-scope', generation: 'one', projectId: 'project', taskId: 'task', taskVersion: 1, toolId: 'shell' }} />
        </ReadingVisibility>,
      ),
    )
    await expect.poll(() => fixture.container.querySelector('[aria-label="进程输出文本"]')?.textContent).toContain('red')
    const output = fixture.container.querySelector<HTMLElement>('[aria-label="进程输出文本"]')!
    expect(output.querySelector('a, img, script, iframe')).toBeNull()
    expect(output.textContent).toContain('链接文字')
    expect(output.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(output.textContent).toContain('clear')
    expect(output.textContent).toContain('italic')
    expect(output.textContent).not.toContain('\u001b')
    const styled = [...output.querySelectorAll<HTMLElement>('span[style]')]
    expect(styled.some((span) => span.style.color.includes('--ansi-red'))).toBe(true)
    expect(styled.some((span) => span.style.fontStyle === 'italic')).toBe(true)
  } finally {
    await fixture.dispose()
  }
})

test('ProcessOutput keeps tail truncation on a safe ANSI sequence boundary', async () => {
  const payload = 'SECRET_PAYLOAD_'.repeat(10)
  const after = `after-${'b'.repeat(ansiInputLimit - 100)}`
  const raw = `${'a'.repeat(10)}\u001b]0;${payload}\u0007${after}`
  const fixture = mountBrowserTest({
    getProcessOutput: async () => ({
      cursor: 1,
      truncated: false,
      chunks: [{ sequence: 1, stream: 'stdout', text: raw }],
    }),
  })
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <ReadingVisibility value>
          <ProcessOutputView input={{ scopeId: 'ansi-tail-scope', generation: 'one', projectId: 'project', taskId: 'task', taskVersion: 1, toolId: 'shell' }} />
        </ReadingVisibility>,
      ),
    )
    const output = () => fixture.container.querySelector<HTMLElement>('[aria-label="进程输出文本"]')!
    await expect.poll(() => output()?.textContent).toContain('after-')
    expect(output().textContent).not.toContain('SECRET_PAYLOAD')
    expect(output().textContent).not.toContain('\u001b')
  } finally {
    await fixture.dispose()
  }
})

test('ProcessOutput carries open ANSI control strings across truncated polling rounds', async () => {
  let reads = 0
  const first = `${'a'.repeat(ansiInputLimit + 32)}\u001b]0;SECRET_ROUND_`
  const second = 'PAYLOAD_SPLIT\u0007visible-round-tail'
  const fixture = mountBrowserTest({
    getProcessOutput: async () => {
      reads += 1
      if (reads === 1) return { cursor: 1, truncated: false, chunks: [{ sequence: 1, stream: 'stdout', text: first }] }
      if (reads === 2) return { cursor: 2, truncated: false, chunks: [{ sequence: 2, stream: 'stdout', text: second }] }
      return { cursor: 2, truncated: false, chunks: [] }
    },
  })
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <ReadingVisibility value>
          <ProcessOutputView input={{ scopeId: 'ansi-round-scope', generation: 'one', projectId: 'project', taskId: 'task', taskVersion: 1, toolId: 'shell' }} />
        </ReadingVisibility>,
      ),
    )
    const output = () => fixture.container.querySelector<HTMLElement>('[aria-label="进程输出文本"]')!
    await expect.poll(() => output()?.textContent ?? '', { timeout: 3000 }).toContain('visible-round-tail')
    expect(output().textContent).not.toContain('SECRET_ROUND')
    expect(output().textContent).not.toContain('PAYLOAD_SPLIT')
    expect(output().textContent).not.toContain('\u001b')
    expect(output().textContent).toContain('a'.repeat(16))
    expect(fixture.container.textContent).toContain('输出已截断')
  } finally {
    await fixture.dispose()
  }
})

test('ANSI streaming scanner handles split sequences, terminators and malformed escapes across chunks', () => {
  const feed = (chunks: string[]): string => {
    let state = createAnsiStreamState()
    return chunks
      .map((chunk) => {
        const next = pushAnsiStream(state, chunk)
        state = next.state
        return next.text
      })
      .join('')
  }
  expect(feed(['a\u001b', '[31mred\u001b[0m'])).toBe('a\u001b[31mred\u001b[0m')
  expect(feed(['before\u001b]0;sec', 'ret\u0007after'])).toBe('beforeafter')
  expect(feed(['a\u001bPpay', 'load\u001b', '\\b'])).toBe('ab')
  expect(feed(['x\u001b', '\nrest'])).toBe('x\nrest')
  expect(feed(['x\u001b[31', '\nrest'])).toBe('x\nrest')
  expect(feed(['x\u009b31\nrest'])).toBe('x\nrest')
})

test('ANSI parser strips ESC intermediate sequences, unterminated escapes, C1 controls and bounds input', () => {
  const escaped = 'a\u001b(Bb\u001b#8c\u001b[31mred\u001b[0m'
  const segments = parseAnsi(escaped)
  expect(segments.map((segment) => segment.text).join('')).toBe('abcred')
  expect(segments.some((segment) => segment.text.includes('\u001b'))).toBe(false)
  expect(segments.find((segment) => segment.text === 'red')?.style.foreground).toBe(1)

  expect(
    parseAnsi('start\u001b[31')
      .map((segment) => segment.text)
      .join(''),
  ).toBe('start')
  expect(
    parseAnsi('keep\u001b(')
      .map((segment) => segment.text)
      .join(''),
  ).toBe('keep')
  expect(
    parseAnsi('drop\u001b]8;;https://evil.invalid')
      .map((segment) => segment.text)
      .join(''),
  ).toBe('drop')
  expect(
    parseAnsi('plain\u001b')
      .map((segment) => segment.text)
      .join(''),
  ).toBe('plain')

  expect(
    parseAnsi('keep\u001b\nnext')
      .map((segment) => segment.text)
      .join(''),
  ).toBe('keep\nnext')
  expect(
    parseAnsi('keep\u001b(\nnext')
      .map((segment) => segment.text)
      .join(''),
  ).toBe('keep\nnext')
  expect(
    parseAnsi('keep\u001b[31\nnext')
      .map((segment) => segment.text)
      .join(''),
  ).toBe('keep\nnext')
  expect(
    parseAnsi('keep\u009b31\nnext')
      .map((segment) => segment.text)
      .join(''),
  ).toBe('keep\nnext')
  expect(
    parseAnsi('keep\u001b\u001b[31mred')
      .map((segment) => segment.text)
      .join(''),
  ).toBe('keepred')

  const c1 = 'c1\u009b2J\u009d8;;https://evil.invalid\u0007link\u009c ok\u0085\u0084end\u009fhidden'
  const stripped = parseAnsi(c1)
    .map((segment) => segment.text)
    .join('')
  expect(stripped).toBe('c1link okend')
  expect([...stripped].every((char) => char.charCodeAt(0) !== 0x1b && (char.charCodeAt(0) < 0x80 || char.charCodeAt(0) > 0x9f))).toBe(true)

  const bounded = parseAnsi(`${'a'.repeat(ansiInputLimit)}tail`)
  expect(bounded.map((segment) => segment.text).join('')).toBe('a'.repeat(ansiInputLimit))

  const hugeParams = `\u001b[${'1;'.repeat(400)}31mred`
  expect(
    parseAnsi(hugeParams)
      .map((segment) => segment.text)
      .join(''),
  ).toBe('red')
})

test('ANSI parser swallows string controls and bidi controls while preserving SGR styling', () => {
  const input =
    'a\u001bPdcs-secret\u001b\\b\u001b_apc-secret\u001b\\c\u001b^pm-secret\u001b\\d\u001bXsos-secret\u001b\\e' +
    '\u0090c1-dcs\u009c\u0098c1-sos\u009c\u009ec1-pm\u009c\u009fc1-apc\u009c' +
    '\u200e\u200f\u061c\u202e\u2066\u2069 f\u001b[31mred\u001b[0m'
  const segments = parseAnsi(input)
  const stripped = segments.map((segment) => segment.text).join('')
  expect(stripped).toBe('abcde fred')
  expect(hasTerminalOrBidiControl(stripped)).toBe(false)
  expect(stripped).not.toContain('secret')
  expect(stripped).not.toContain('c1-')
  expect(segments.find((segment) => segment.text === 'red')?.style.foreground).toBe(1)
})

test('ANSI truncation keeps control-sequence and UTF-16 surrogate boundaries', () => {
  const payload = 'secret'.repeat(20)
  const oscTail = `a\u001b]0;${payload}\u0007tail`
  const tail = truncateAnsiTail(oscTail, 12)
  expect(tail).toBe('tail')
  expect(
    parseAnsi(tail)
      .map((segment) => segment.text)
      .join(''),
  ).toBe('tail')
  expect(tail).not.toContain('secret')

  const surrogateTail = truncateAnsiTail('abcde😀xyz', 4)
  expect(surrogateTail).toBe('xyz')
  expect(hasLoneSurrogate(surrogateTail)).toBe(false)

  const headText = parseAnsi(`${'a'.repeat(ansiInputLimit - 1)}😀tail`)
    .map((segment) => segment.text)
    .join('')
  expect(headText).toBe('a'.repeat(ansiInputLimit - 1))
  expect(headText.length).toBe(ansiInputLimit - 1)
  expect(hasLoneSurrogate(headText)).toBe(false)

  const oscHead = `${'b'.repeat(ansiInputLimit - 2)}\u001b]0;payload\u0007tail`
  expect(
    parseAnsi(oscHead)
      .map((segment) => segment.text)
      .join(''),
  ).toBe('b'.repeat(ansiInputLimit - 2))
})

test('ANSI segments merge adjacent identical styles and bound adversarial span trees', () => {
  const merged = parseAnsi('a\u001b[0m\u001b[0mb\u001b[31mc\u001b[0m\u001b[31md')
  expect(merged.map((segment) => segment.text)).toEqual(['ab', 'cd'])
  expect(merged[0]?.style.foreground).toBeUndefined()
  expect(merged[1]?.style.foreground).toBe(1)

  const resetOnly = parseAnsi('a\u001b[0m\u001b[0m\u001b[0mb')
  expect(resetOnly).toHaveLength(1)
  expect(resetOnly[0]?.text).toBe('ab')

  const total = ansiSegmentLimit + 500
  const expectedText = Array.from({ length: total }, (_, index) => String.fromCharCode(97 + (index % 26))).join('')
  const adversarial = Array.from({ length: total }, (_, index) => `\u001b[3${index % 8}m${expectedText[index]}`).join('')
  const parsed = parseAnsi(adversarial)
  expect(parsed.length).toBeLessThanOrEqual(ansiSegmentLimit + 1)
  expect(parsed.map((segment) => segment.text).join('')).toBe(expectedText)
})

test('DiffCodeBlock copy keeps original diff text while visual markers and blank lines stay out of line content', async () => {
  const copied: string[] = []
  const fixture = mountBrowserTest({
    copyMessage: async ({ text }) => {
      copied.push(text)
    },
  })
  const patch = '--- a/file\n+++ b/file\n@@ -1,2 +1,3 @@\n-removed line\n+\n+added line\n unchanged'
  try {
    await settleBrowserTest(() => fixture.root.render(<DiffCodeBlock text={patch} ariaLabel="文件补丁" />))
    const lines = [...fixture.container.querySelectorAll<HTMLElement>('[data-slot="code-block-line"]')]
    expect(lines.map((line) => line.getAttribute('data-diff'))).toEqual([null, null, null, 'removed', 'added', 'added', null])
    const contents = lines.map((line) => line.querySelector('[data-slot="code-block-line-content"]')?.textContent)
    expect(contents[3]).toBe('removed line')
    expect(contents[4]).toBe('\u200b')
    expect(contents[5]).toBe('added line')
    expect(fixture.container.querySelectorAll('[data-slot="code-block-line-number"]')).toHaveLength(0)
    await act(async () => {
      await userEvent.click(page.getByRole('button', { name: '复制代码', exact: true }))
    })
    await expect.poll(() => copied).toEqual([patch])
  } finally {
    await fixture.dispose()
  }
})

test('DiffCodeBlock distinguishes file headers from hunk lines beginning with ++ or --', async () => {
  const fixture = mountBrowserTest()
  try {
    const multiFile = [
      'diff --git a/one.ts b/one.ts',
      '--- a/one.ts',
      '+++ b/one.ts',
      '@@ -1,3 +1,3 @@',
      '---dashes',
      '+++i;',
      '++plus',
      '--decrement;',
      '-removed',
      '+added',
      'diff --git a/two.ts b/two.ts',
      '--- a/two.ts',
      '+++ b/two.ts',
      '@@ -1 +1 @@',
      '-oldTwo',
      '+newTwo',
    ].join('\n')
    await settleBrowserTest(() => fixture.root.render(<DiffCodeBlock text={multiFile} ariaLabel="多文件补丁" />))
    const readLines = (): { diff: string | null; content: string }[] =>
      [...fixture.container.querySelectorAll<HTMLElement>('[data-slot="code-block-line"]')].map((line) => ({
        diff: line.getAttribute('data-diff'),
        content: line.querySelector('[data-slot="code-block-line-content"]')?.textContent ?? '',
      }))
    const lines = readLines()
    expect(lines.map((line) => line.diff)).toEqual([null, null, null, null, 'removed', 'added', 'added', 'removed', 'removed', 'added', null, null, null, null, 'removed', 'added'])
    expect(lines[4]?.content).toBe('--dashes')
    expect(lines[5]?.content).toBe('++i;')
    expect(lines[6]?.content).toBe('+plus')
    expect(lines[7]?.content).toBe('-decrement;')
    expect(lines[10]?.content).toBe('diff --git a/two.ts b/two.ts')
    expect(lines[14]?.content).toBe('oldTwo')
    expect(lines[15]?.content).toBe('newTwo')

    const simple = ['--- a/simple.ts', '+++ b/simple.ts', '@@ -1,1 +1,1 @@', '+++i;', '---stay;'].join('\n')
    await settleBrowserTest(() => fixture.root.render(<DiffCodeBlock text={simple} ariaLabel="简单补丁" />))
    const simpleLines = readLines()
    expect(simpleLines.map((line) => line.diff)).toEqual([null, null, null, 'added', 'removed'])
    expect(simpleLines[3]?.content).toBe('++i;')
    expect(simpleLines[4]?.content).toBe('--stay;')
  } finally {
    await fixture.dispose()
  }
})

test('DiffCodeBlock bounds huge diffs to a low-cost preview while copying the complete patch', async () => {
  const copied: string[] = []
  const fixture = mountBrowserTest({
    copyMessage: async ({ text }) => {
      copied.push(text)
    },
  })
  try {
    const hunkLines = Array.from({ length: diffDisplayLineLimit + 20 }, (_, index) => `+line ${index}`)
    const huge = ['--- a/large.txt', '+++ b/large.txt', `@@ -0,0 +1,${hunkLines.length} @@`, ...hunkLines].join('\n')
    await settleBrowserTest(() => fixture.root.render(<DiffCodeBlock text={huge} ariaLabel="大补丁" />))
    expect(fixture.container.textContent).toContain('Diff 过大，仅显示开头预览；复制仍保留完整补丁。')
    expect(fixture.container.querySelectorAll('[data-slot="code-block-line"]')).toHaveLength(0)
    const content = fixture.container.querySelector('.code-block-content')!
    expect(content.textContent).toContain('+line 0')
    expect(content.textContent).not.toContain(`+line ${diffDisplayLineLimit + 19}`)
    await act(async () => {
      await userEvent.click(page.getByRole('button', { name: '复制代码', exact: true }))
    })
    await expect.poll(() => copied).toEqual([huge])

    const longLine = `+${'z'.repeat(diffDisplayCharLimit + 100)}`
    await settleBrowserTest(() => fixture.root.render(<DiffCodeBlock text={longLine} ariaLabel="超长行补丁" />))
    const bounded = fixture.container.querySelector('.code-block-content')!.textContent ?? ''
    expect(bounded.length).toBeLessThanOrEqual(diffDisplayCharLimit)
    expect(fixture.container.textContent).toContain('Diff 过大，仅显示开头预览；复制仍保留完整补丁。')
  } finally {
    await fixture.dispose()
  }
})

test('code blocks default to keyboard-focusable pre content and keep utility overrides and adaptive line numbers', async () => {
  const fixture = mountBrowserTest()
  try {
    const patch = '--- a/file\n+++ b/file\n@@ -1 +1 @@\n-old\n+new'
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <PlainCodeBlock text="plain output" ariaLabel="纯文本输出" className="text-xs" />
          <DiffCodeBlock text={patch} ariaLabel="补丁输出" />
          <div data-testid="small-number">
            <HighlightedCodeBlock source="one" language="text" highlight={false} lineNumbers lineNumberStart={0} copyable={false} wrapable={false} showHeader={false} />
          </div>
          <div data-testid="large-number">
            <HighlightedCodeBlock source="thousand" language="text" highlight={false} lineNumbers lineNumberStart={999} copyable={false} wrapable={false} showHeader={false} />
          </div>
          <div data-testid="mixed-number">
            <HighlightedCodeBlock source={'nine\nten\neleven'} language="text" highlight={false} lineNumbers lineNumberStart={8} copyable={false} wrapable={false} showHeader={false} />
          </div>
        </>,
      ),
    )
    const contents = [...fixture.container.querySelectorAll<HTMLElement>('.code-block-content')]
    expect(contents[0]?.tabIndex).toBe(0)
    expect(contents[0]?.getAttribute('aria-label')).toBe('纯文本输出')
    expect(getComputedStyle(contents[0]!).fontSize).toBe('12px')
    expect(contents[1]?.tabIndex).toBe(0)
    expect(contents[1]?.getAttribute('aria-label')).toBe('补丁输出')
    const smallNumber = fixture.container.querySelector<HTMLElement>('[data-testid="small-number"] [data-slot="code-block-line-number"]')!
    const largeNumber = fixture.container.querySelector<HTMLElement>('[data-testid="large-number"] [data-slot="code-block-line-number"]')!
    expect(largeNumber.getAttribute('data-line-number')).toBe('1000')
    expect(largeNumber.getBoundingClientRect().width).toBeGreaterThan(smallNumber.getBoundingClientRect().width)
    expect(largeNumber.scrollWidth).toBeLessThanOrEqual(largeNumber.clientWidth + 1)
    const mixedNumbers = [...fixture.container.querySelectorAll<HTMLElement>('[data-testid="mixed-number"] [data-slot="code-block-line-number"]')]
    expect(mixedNumbers.map((node) => node.getAttribute('data-line-number'))).toEqual(['9', '10', '11'])
    expect(mixedNumbers[0]!.getBoundingClientRect().width).toBeCloseTo(mixedNumbers[1]!.getBoundingClientRect().width, 1)
  } finally {
    await fixture.dispose()
  }
})

test('schedule, job and PTC terminal outputs strip ESC and OSC payloads while keeping ANSI styling', async () => {
  const dangerous = '\u001b]0;HIDDEN_TITLE\u0007\u001b]8;;https://evil.invalid\u0007link\u001b]8;;\u0007 \u001b[31mred\u001b[0m \u001b[2Jclear'
  const jobScope: JobListRequest = { scopeId: 'ansi-job', generation: 'one', projectId: 'project', conversationId: 'session' }
  const job: JobView = {
    id: 'job-ansi',
    owner: 'host',
    kind: 'process',
    label: 'ansi output job',
    source: { projectId: 'project', conversationId: 'session', taskId: 'task', taskVersion: 1, toolId: 'tool' },
    status: 'completed',
    delivery: 'quiet',
    startedAt: 1,
    output: { earliest: 0, total: 100 },
  }
  const fixture = mountBrowserTest({
    getJobOutput: async ({ from }) => ({
      job,
      text: `${dangerous} job-unique`,
      from,
      next: from + 100,
      lossy: false,
    }),
  })
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <ScheduleCommandOutput executionKind="command" command={{ exitCode: 0, output: `${dangerous} sched`, durationMs: 5, timedOut: false, truncated: false }} />
          <PtcResultCard
            value={{
              programFormat: 'script',
              retainsState: false,
              logs: [`${dangerous} ptc`],
              toolCalls: { completed: 0, failed: 0 },
              durationMs: 3,
              dispatched: true,
              sandbox: { mode: 'read-only', runner: 'quickjs', enforcement: 'full' },
              content: [{ type: 'text', text: 'ok' }],
              code: 'return 1',
              description: 'ANSI 日志',
            }}
          />
          <ReadingVisibility value>
            <JobDirectorySection input={jobScope} directory={{ live: [job], history: [] }} error="" loading={false} refresh={() => {}} />
          </ReadingVisibility>
        </>,
      ),
    )
    await settleBrowserTest(() => {
      fixture.container.querySelector<HTMLElement>('[data-job-id] [data-slot="collapsible-trigger"]')!.click()
    })
    await expect.poll(() => fixture.container.textContent).toContain('job-unique')
    const text = fixture.container.textContent ?? ''
    expect(text).toContain('sched')
    expect(text).toContain('ptc')
    expect(text).toContain('job-unique')
    expect(text).not.toContain('HIDDEN_TITLE')
    expect(text).not.toContain('\u001b')
    expect(fixture.container.querySelector('a, img, script, iframe')).toBeNull()
    const styled = [...fixture.container.querySelectorAll<HTMLElement>('.code-block-content span[style]')]
    expect(styled.some((span) => span.style.color.includes('--ansi-red'))).toBe(true)
  } finally {
    await fixture.dispose()
  }
})

test('CodeBlock and Trace primitives keep line chrome out of copied text and expand on demand', async () => {
  const copied: string[] = []
  let lazyMounts = 0
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <CodeBlock>
            <div>
              <CodeBlockLine lineNumber={1}>first</CodeBlockLine>
              <CodeBlockLine lineNumber={2}> </CodeBlockLine>
              <CodeBlockLine lineNumber={3} diff="added">
                third
              </CodeBlockLine>
            </div>
            <CodeBlockCopyButton
              text={'first\n\nthird'}
              onCopy={(text) => {
                copied.push(text)
              }}
            />
          </CodeBlock>
          <Trace aria-label="追踪">
            <TraceLine status="success">
              <TraceTitle>工具</TraceTitle>
            </TraceLine>
            <TraceCollapsible>
              <TraceCollapsibleTrigger>展开详情</TraceCollapsibleTrigger>
              <TraceCollapsibleContent>
                <span
                  ref={() => {
                    lazyMounts++
                  }}
                >
                  详情
                </span>
              </TraceCollapsibleContent>
            </TraceCollapsible>
          </Trace>
        </>,
      ),
    )
    expect(fixture.container.querySelectorAll('[data-slot="trace-line"]').length).toBeGreaterThanOrEqual(1)
    expect(fixture.container.querySelector('[data-slot="trace-line"]')?.getAttribute('data-status')).toBe('success')
    expect(fixture.container.querySelector('[data-slot="code-block-line"][data-diff="added"]')).not.toBeNull()
    expect(fixture.container.querySelectorAll('[data-slot="code-block-line-number"]').length).toBe(3)
    await act(async () => {
      await userEvent.click(page.getByRole('button', { name: '复制代码', exact: true }))
    })
    await expect.poll(() => copied).toEqual(['first\n\nthird'])
    const lazyBefore = lazyMounts
    await act(async () => {
      await userEvent.click(page.getByRole('button', { name: '展开详情', exact: true }))
    })
    await expect.element(page.getByText('详情', { exact: true })).toBeVisible()
    expect(lazyMounts).toBeGreaterThan(lazyBefore)
    await act(async () => {
      await userEvent.click(page.getByRole('button', { name: '展开详情', exact: true }))
    })
    expect(page.getByText('详情', { exact: true }).query()).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('long plain output stays inside the narrow column without horizontal page overflow', async () => {
  const fixture = mountBrowserTest()
  try {
    await page.viewport(320, 640)
    await settleBrowserTest(() =>
      fixture.root.render(
        <div data-layout-frame style={{ width: '320px', maxWidth: '100%' }}>
          <PlainCodeBlock text={`${'very-long-token-'.repeat(80)}`} ariaLabel="长输出" />
          <AnsiText text={'\u001b[32m' + 'wide-'.repeat(200) + '\u001b[0m'} />
        </div>,
      ),
    )
    const frame = fixture.container.querySelector<HTMLElement>('[data-layout-frame]')!
    expect(frame.scrollWidth).toBeLessThanOrEqual(frame.clientWidth + 1)
  } finally {
    await fixture.dispose()
  }
})
