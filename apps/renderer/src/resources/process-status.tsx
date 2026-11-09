import { useVisiblePolling } from '../hooks/use-visible-polling.ts'
import { useEffect, useRef, useState, type ReactElement } from 'react'
import type { SandboxSupport, ProcessRead } from '@workspace/contracts'
import { Button } from '@workspace/ui/components/button'

export const SandboxPanel = (): ReactElement => {
  const [status, setStatus] = useState<SandboxSupport | null>(null)
  const [error, setError] = useState(false)
  const [revision, setRevision] = useState(0)
  useEffect((): (() => void) => {
    let active = true
    void window.harness?.getSandboxSupport().then(
      (value): void => {
        if (active) {
          setStatus(value)
          setError(false)
        }
      },
      (): void => {
        if (active) setError(true)
      },
    )
    return (): void => {
      active = false
    }
  }, [revision])
  return (
    <section aria-label="进程沙箱" className="settings-section">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-medium">进程沙箱</h2>
        <Button variant="outline" size="sm" onClick={(): void => setRevision((value) => value + 1)}>
          刷新支持状态
        </Button>
      </div>
      {error ? (
        <p role="alert">无法读取进程沙箱状态。</p>
      ) : status ? (
        <>
          <p role="status">
            {status.platform} / {status.arch} · {status.runner} · {status.enforcement} · {status.available ? '组件可用，执行时核验' : '受限执行不可用'}
          </p>
          <p className="text-sm">
            bash {status.shells.bash ? '可用' : '缺失'} · pwsh {status.shells.pwsh ? '可用' : '缺失'} · PTY {status.shells.pty ? '可用' : '缺失'}
          </p>
          {status.missing.length ? (
            <ul className="list-inside list-disc text-sm">
              {status.missing.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          ) : null}
          <p className="text-muted-foreground text-sm">{status.boundary}</p>
        </>
      ) : (
        <p role="status">{window.harness ? '正在检查进程资源…' : '桌面应用中可用'}</p>
      )}
    </section>
  )
}

/** Poll only expanded, running Shell calls; keep a bounded local view of the main-owned tail. */
const ProcessOutput = ({ input }: { input: Omit<ProcessRead, 'cursor'> }): ReactElement => {
  const [view, setView] = useState({ text: '', truncated: false, error: false })
  const { scopeId, generation, projectId, taskId, taskVersion, toolId } = input
  const cursor = useRef(0)
  useVisiblePolling(
    JSON.stringify([scopeId, generation, projectId, taskId, taskVersion, toolId]),
    400,
    () => window.harness!.getProcessOutput({ scopeId, generation, projectId, taskId, taskVersion, toolId, cursor: cursor.current }),
    (output) => {
      if (!output) return
      cursor.current = output.cursor
      setView((saved) => {
        const text = saved.text + output.chunks.map((chunk) => chunk.text).join('')
        return { text: text.slice(-131072), truncated: saved.truncated || output.truncated || text.length > 131072, error: false }
      })
    },
    () => setView({ text: '', truncated: false, error: true }),
  )
  return (
    <div aria-label="进程增量输出">
      {view.error ? (
        <p role="alert">输出权限或进程已失效。</p>
      ) : (
        <>
          {view.truncated ? <p role="status">输出已截断，仅保留有界内容。</p> : null}
          <pre className="max-h-80 overflow-auto break-all whitespace-pre-wrap">{view.text || '等待进程输出…'}</pre>
          <p className="text-muted-foreground text-sm">取消请使用会话的停止操作；退出与清理确认后才保存最终结果。</p>
        </>
      )}
    </div>
  )
}

export const ProcessOutputView = ({ input }: { input: Omit<ProcessRead, 'cursor'> }): ReactElement => (
  <ProcessOutput key={JSON.stringify([input.scopeId, input.generation, input.projectId, input.taskId, input.taskVersion, input.toolId])} input={input} />
)
