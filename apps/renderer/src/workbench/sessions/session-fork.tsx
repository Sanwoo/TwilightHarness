import { useContext, useRef, useState, type ReactElement } from 'react'
import { GitBranch } from 'lucide-react'
import { toast } from 'sonner'
import type { ConversationTurnDisplay } from '@workspace/shared/resources'
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { ForkSessionRequest } from '@workspace/shared/sessions'
import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogTrigger } from '@workspace/ui/components/dialog'
import { useLocalView } from '../../app/local-state.ts'
import { refreshWorkbench, selectWorkbench } from '../workbench-state.ts'
import { useWorkspaceShell } from '../workspace-shell.ts'
import { HistoryRequestContext } from '../conversation/conversation-history-context.ts'
import type { ConversationEntry } from '../execution/task-presentation.ts'
import { desktopClient } from '../../app/clients/sessions.ts'
import { settleAsync } from '../../app/async-result.ts'
import { ipcErrorMessage } from '../../app/ipc-error.ts'

interface ForkTarget {
  scope: LocalScopeInput
  projectId: string
  conversationId: string
  turn: ConversationTurnDisplay
  atSeq?: number | undefined
}

interface ForkSessionModel {
  open: boolean
  busy: boolean
  navigated: { current: boolean }
  openDialog: () => void
  changeOpen: (value: boolean) => void
  cancelDialog: () => void
  fork: () => Promise<void>
}

const useForkSession = ({ scope, projectId, conversationId, turn, atSeq }: ForkTarget): ForkSessionModel => {
  const history = useContext(HistoryRequestContext)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const request = useRef<ForkSessionRequest | null>(null)
  const navigated = useRef(false)
  /** Persist a branch intent and navigate only if the originating profile is still active. */
  const fork = async (): Promise<void> => {
    const requestId = request.current
    if (!requestId) return
    setBusy(true)
    setFailed(false)
    const outcome = await settleAsync(async () => {
      const entry = await desktopClient.forkSession(requestId)
      const snapshot = useLocalView.getState().snapshot
      if (snapshot?.scopeId !== scope.scopeId || snapshot.generation !== scope.generation) return
      await refreshWorkbench(scope)
      const latest = useLocalView.getState().snapshot
      if (latest?.scopeId !== scope.scopeId || latest.generation !== scope.generation) return
      selectWorkbench(projectId, entry.taskId)
      navigated.current = true
      useWorkspaceShell.setState({ creating: true, sessionId: entry.id, draft: '', sessionError: '' })
      setOpen(false)
      request.current = null
    })
    if (!outcome.ok) {
      setFailed(true)
      toast.error(ipcErrorMessage(outcome.error, '创建会话分支失败，请核对来源会话与连接后重试。'), { id: 'session-fork' })
    }
    setBusy(false)
  }
  const openDialog = (): void => {
    navigated.current = false
    setFailed(false)
    if (!request.current) {
      request.current = {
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
    }
  }
  const changeOpen = (value: boolean): void => {
    if (busy) return
    if (!value && !failed) request.current = null
    setOpen(value)
  }
  const cancelDialog = (): void => {
    if (!failed) request.current = null
    setOpen(false)
  }
  return { open, busy, navigated, openDialog, changeOpen, cancelDialog, fork }
}

const ForkSessionDialog = ({ label, atSeq, model }: { label: string; atSeq?: number | undefined; model: ForkSessionModel }): ReactElement => {
  const { open, busy, navigated } = model
  return (
    <Dialog open={open} onOpenChange={model.changeOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" onClick={model.openDialog}>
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
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={model.cancelDialog}>
            取消
          </Button>
          <Button
            disabled={busy}
            onClick={(): void => {
              void model.fork()
            }}
          >
            {busy ? '创建中…' : '创建分支'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Fork a confirmed round once; retries keep the same identity and never start a task. */
export const ForkSessionButton = ({ scope, projectId, conversationId, turn, atSeq, label: labelInput }: ForkTarget & { label?: string }): ReactElement => {
  const label = labelInput === undefined ? '从此轮创建分支' : labelInput
  const model = useForkSession({ scope, projectId, conversationId, turn, atSeq })
  return <ForkSessionDialog label={label} atSeq={atSeq} model={model} />
}

/** Only persisted message positions can name an exact fork boundary. */
export const ForkMessageButton = ({ entry, turn }: { entry: ConversationEntry; turn: ConversationTurnDisplay }): ReactElement | null => {
  const input = useContext(HistoryRequestContext)
  return input && entry.forkAtSeq !== undefined ? (
    <ForkSessionButton scope={input} projectId={input.projectId} conversationId={input.conversationId} turn={turn} atSeq={entry.forkAtSeq} label="从这里分支" />
  ) : null
}
