import type { ProcessRead } from '@workspace/shared/capabilities'
import { useRef, useState, type ReactElement } from 'react'
import { useVisiblePolling } from '../../hooks/use-visible-polling.ts'
import { useReadingVisible } from '../../hooks/reading-visibility.ts'
import { desktopClient } from '../../app/clients/resources.ts'

/** Poll only expanded, running Shell calls; keep a bounded local view of the main-owned tail. */
const ProcessOutput = ({ input }: { input: Omit<ProcessRead, 'cursor'> }): ReactElement => {
  const [view, setView] = useState({ text: '', truncated: false, error: false })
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
        setView((previous) => (previous.text || previous.error || previous.truncated ? { text: '', truncated: false, error: false } : previous))
        return
      }
      cursor.current = output.cursor
      setView((saved) => {
        if (!output.chunks.length && !output.truncated && !saved.error) return saved
        const text = saved.text + output.chunks.map((chunk) => chunk.text).join('')
        return { text: text.slice(-131072), truncated: saved.truncated || output.truncated || text.length > 131072, error: false }
      })
    },
    () => setView((saved) => (saved.error ? saved : { ...saved, error: true })),
    visible,
  )
  return (
    <div aria-label="进程增量输出" className="flex min-w-0 flex-col gap-3">
      {view.error ? <p role="alert">进程输出读取失败，正在重新读取。</p> : null}
      {view.truncated ? <p role="status">输出已截断，仅保留有界内容。</p> : null}
      <pre className="bg-card max-h-80 overflow-auto rounded-lg border p-3 font-mono text-xs leading-5 break-all whitespace-pre-wrap">{view.text || '等待进程输出…'}</pre>
      <p className="text-muted-foreground text-sm">取消请使用会话的停止操作；退出与清理确认后才保存最终结果。</p>
    </div>
  )
}

export const ProcessOutputView = ({ input }: { input: Omit<ProcessRead, 'cursor'> }): ReactElement => (
  <ProcessOutput key={JSON.stringify([input.scopeId, input.generation, input.projectId, input.taskId, input.taskVersion, input.toolId])} input={input} />
)
