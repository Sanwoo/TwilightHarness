import { useContext, useRef, useState, type ReactElement } from 'react'
import { GitBranch } from 'lucide-react'
import type { ConversationTurnDisplay, LocalScopeInput, ForkSessionRequest } from '@workspace/shared'
import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogTrigger } from '@workspace/ui/components/dialog'
import { useLocalView } from '../../app/local-state.ts'
import { refreshWorkbench, selectWorkbench } from '../workbench-state.ts'
import { useWorkspaceShell } from '../workspace-shell.ts'
import { HistoryRequestContext } from '../conversation/conversation-history-context.ts'
import type { ConversationEntry } from '../execution/task-presentation.ts'

/** Fork a confirmed round once; retries keep the same identity and never start a task. */
export const ForkSessionButton = ({
  scope,
  projectId,
  conversationId,
  turn,
  atSeq,
  label = '从此轮创建分支',
}: {
  scope: LocalScopeInput
  projectId: string
  conversationId: string
  turn: ConversationTurnDisplay
  atSeq?: number
  label?: string
}): ReactElement => {
  const history = useContext(HistoryRequestContext)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<ForkSessionRequest | null>(null)
  const navigated = useRef(false)
  /** Persist a branch intent and navigate only if the originating profile is still active. */
  const fork = async (): Promise<void> => {
    if (!request.current) return
    setBusy(true)
    setError('')
    try {
      const entry = await window.harness!.forkSession(request.current)
      if (useLocalView.getState().snapshot?.scopeId !== scope.scopeId || useLocalView.getState().snapshot?.generation !== scope.generation) return
      await refreshWorkbench(scope)
      if (useLocalView.getState().snapshot?.scopeId !== scope.scopeId || useLocalView.getState().snapshot?.generation !== scope.generation) return
      selectWorkbench(projectId, entry.taskId)
      navigated.current = true
      useWorkspaceShell.setState({ creating: true, sessionId: entry.id, draft: '', sessionError: '' })
      setOpen(false)
      request.current = null
    } catch (error: unknown) {
      setError(error instanceof Error ? error.message : '分支未确认。请核对来源和连接后重试。')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(value): void => {
        if (busy) return
        if (!value && !error) request.current = null
        setOpen(value)
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          onClick={(): void => {
            navigated.current = false
            request.current ??= {
              scopeId: scope.scopeId,
              generation: scope.generation,
              projectId,
              conversationId,
              taskId: turn.taskId,
              taskVersion: turn.taskVersion,
              attempt: turn.attempt,
              requestId: crypto.randomUUID(),
              ...(atSeq !== undefined ? { atSeq } : {}),
              ...(history?.child ? { child: history.child } : {}),
            }
          }}
        >
          <GitBranch data-icon="inline-start" />
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent
        onCloseAutoFocus={(event): void => {
          if (navigated.current) {
            event.preventDefault()
            document.getElementById('workspace-main')?.focus({ preventScroll: true })
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{atSeq === undefined ? '从最近完成轮次创建分支' : '从这里分支'}</DialogTitle>
          <DialogDescription>
            {atSeq === undefined ? '保留最近已结束轮次的历史。' : `保留到事件 ${atSeq}（含）的历史。`}未闭合调用将标明未开始或结果未知；来源会话和工作区文件保持原样。发送后在独立分支继续。
          </DialogDescription>
        </DialogHeader>
        {error ? <p role="alert">{error}</p> : null}
        <DialogFooter>
          <Button
            variant="outline"
            disabled={busy}
            onClick={(): void => {
              if (!error) request.current = null
              setOpen(false)
            }}
          >
            取消
          </Button>
          <Button
            disabled={busy}
            onClick={(): void => {
              void fork()
            }}
          >
            {busy ? '创建中…' : '创建分支'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Only persisted message positions can name an exact fork boundary. */
export const ForkMessageButton = ({ entry, turn }: { entry: ConversationEntry; turn: ConversationTurnDisplay }): ReactElement | null => {
  const input = useContext(HistoryRequestContext)
  return input && entry.forkAtSeq !== undefined ? (
    <ForkSessionButton scope={input} projectId={input.projectId} conversationId={input.conversationId} turn={turn} atSeq={entry.forkAtSeq} label="从这里分支" />
  ) : null
}
