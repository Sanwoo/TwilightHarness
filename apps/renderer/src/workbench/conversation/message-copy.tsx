import { useEffect, useRef, useState, type ReactElement } from 'react'
import { Check, Copy } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'
import { TooltipHint } from '@workspace/ui/composites/tooltip-hint'
import { desktopClient, getDesktopBridge } from '../../app/clients/sessions.ts'

/** Copy the actual message text and announce success or a recoverable clipboard failure. */
export const MessageCopy = ({ text, code = false }: { text: string; code?: boolean }): ReactElement => {
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)
  const lifetime = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    (): (() => void) => (): void => {
      lifetime.current++
      clearTimeout(timer.current)
    },
    [],
  )
  return (
    <div className={code ? 'code-copy' : 'message-actions'}>
      <TooltipHint content={code ? '复制代码' : '复制消息'}>
        <Button
          type="button"
          variant="ghost"
          size={code ? 'sm' : 'icon'}
          aria-label={code ? '复制代码' : '复制消息'}
          disabled={busy}
          onClick={async (): Promise<void> => {
            const owned = lifetime.current
            clearTimeout(timer.current)
            setBusy(true)
            setFeedback('')
            try {
              if (getDesktopBridge()) await desktopClient.copyMessage({ text })
              else await navigator.clipboard.writeText(text)
              if (owned !== lifetime.current) return
              setFeedback('已复制')
              timer.current = setTimeout((): void => setFeedback(''), 1800)
            } catch {
              if (owned === lifetime.current) setFeedback('复制失败，请选中文本复制')
            } finally {
              if (owned === lifetime.current) setBusy(false)
            }
          }}
        >
          {feedback === '已复制' ? <Check /> : <Copy />}
          {code ? (feedback === '已复制' ? '已复制' : '复制') : null}
        </Button>
      </TooltipHint>
      <span role="status" className={code && feedback !== '复制失败，请选中文本复制' ? 'sr-only' : undefined}>
        {feedback}
      </span>
    </div>
  )
}
