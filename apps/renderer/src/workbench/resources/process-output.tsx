import type { ProcessRead } from '@workspace/shared/capabilities'
import { useRef, useState, type ReactElement } from 'react'
import { useVisiblePolling } from '../../hooks/use-visible-polling.ts'
import { useReadingVisible } from '../../hooks/reading-visibility.ts'
import { CodeBlock, CodeBlockContent, CodeBlockHeader, CodeBlockTitle } from '@workspace/ui/components/code-block'
import { desktopClient } from '../../app/clients/resources.ts'
import { ansiInputLimit, createAnsiStreamState, pushAnsiStream, truncateAnsiTail, type AnsiStreamState } from './ansi-parse.ts'
import { AnsiText } from './ansi-text.tsx'

interface ProcessOutputViewState {
  text: string
  truncated: boolean
  error: boolean
  ansi: AnsiStreamState
}

const emptyView = (): ProcessOutputViewState => ({ text: '', truncated: false, error: false, ansi: createAnsiStreamState() })

/** Poll only expanded, running Shell calls; keep a bounded local view of the main-owned tail. */
const ProcessOutput = ({ input }: { input: Omit<ProcessRead, 'cursor'> }): ReactElement => {
  const [view, setView] = useState<ProcessOutputViewState>(emptyView)
  const { scopeId, generation, projectId, taskId, taskVersion, toolId } = input
  const cursor = useRef(0)
  const visible = useReadingVisible()
  useVisiblePolling(
    JSON.stringify([scopeId, generation, projectId, taskId, taskVersion, toolId]),
    400,
    () => desktopClient.getProcessOutput({ scopeId, generation, projectId, taskId, taskVersion, toolId, cursor: cursor.current }),
    (output) => {
      if (!output) {
        cursor.current = 0
        setView((previous) => (previous.text || previous.error || previous.truncated || previous.ansi.mode !== 'text' ? emptyView() : previous))
        return
      }
      const previousCursor = cursor.current
      cursor.current = output.cursor
      const incoming = output.chunks.map((chunk) => chunk.text)
      const continuous =
        output.chunks.every((chunk, index) => chunk.sequence === (index === 0 ? previousCursor + 1 : output.chunks[index - 1]!.sequence + 1)) &&
        (output.chunks.length ? output.chunks.at(-1)!.sequence === output.cursor : output.cursor === previousCursor)
      const reset = !continuous
      setView((saved) => {
        if (!incoming.length && !output.truncated && !saved.error && !reset) return saved
        const streamed = incoming.reduce<{ state: AnsiStreamState; parts: string[] }>(
          (current, chunk) => {
            const next = pushAnsiStream(current.state, chunk)
            current.state = next.state
            current.parts.push(next.text)
            return current
          },
          { state: reset ? createAnsiStreamState() : saved.ansi, parts: [] },
        )
        const text = [saved.text, ...(reset && saved.text ? ['\u001b[0m'] : []), ...streamed.parts].join('')
        const clipped = text.length > ansiInputLimit
        return {
          text: clipped ? truncateAnsiTail(text, ansiInputLimit) : text,
          ansi: streamed.state,
          truncated: saved.truncated || output.truncated || clipped || reset,
          error: false,
        }
      })
    },
    () => setView((saved) => (saved.error ? saved : { ...saved, error: true })),
    visible,
  )
  return (
    <div aria-label="进程增量输出" className="flex min-w-0 flex-col gap-3">
      {view.error ? <p role="alert">进程输出读取失败，正在重新读取。</p> : null}
      {view.truncated ? <p role="status">输出已截断，仅保留有界内容。</p> : null}
      <CodeBlock>
        <CodeBlockHeader>
          <CodeBlockTitle>进程输出</CodeBlockTitle>
        </CodeBlockHeader>
        <CodeBlockContent aria-label="进程输出文本" wrap className="max-h-80 overflow-y-auto">
          {view.text ? <AnsiText text={view.text} /> : '等待进程输出…'}
        </CodeBlockContent>
      </CodeBlock>
      <p className="text-muted-foreground text-sm">取消请使用会话的停止操作；退出与清理确认后才保存最终结果。</p>
    </div>
  )
}

export const ProcessOutputView = ({ input }: { input: Omit<ProcessRead, 'cursor'> }): ReactElement => (
  <ProcessOutput key={JSON.stringify([input.scopeId, input.generation, input.projectId, input.taskId, input.taskVersion, input.toolId])} input={input} />
)
