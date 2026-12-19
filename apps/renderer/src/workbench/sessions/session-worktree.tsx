import { useWorkbench } from '../workbench-state.ts'
import { useResourceAccess } from '../resources/resource-catalog.ts'
import { useEffect, useMemo, useState, type ReactElement } from 'react'
import type { CreateWorktree, WorktreeRequest, WorktreeView } from '@workspace/shared/sessions'
import { Button } from '@workspace/ui/components/button'
import { Input } from '@workspace/ui/components/input'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { desktopClient } from '../../app/clients/sessions.ts'

export const WorktreeSelection = ({ value, onChange, disabled }: { value: CreateWorktree | undefined; onChange: (value: CreateWorktree | undefined) => void; disabled: boolean }): ReactElement => (
  <div className="mb-4 flex min-w-0 flex-col gap-4">
    <Field>
      <FieldLabel htmlFor="session-workspace">会话工作区</FieldLabel>
      <Select value={value ? 'worktree' : 'directory'} disabled={disabled} onValueChange={(kind): void => onChange(kind === 'worktree' ? { repository: '', from: 'HEAD' } : undefined)}>
        <SelectTrigger id="session-workspace">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectItem value="directory">原工作目录</SelectItem>
            <SelectItem value="worktree">新 Git worktree</SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
    {value ? (
      <>
        <Field>
          <FieldLabel htmlFor="worktree-repository">已授权的 Git 仓库路径</FieldLabel>
          <Input id="worktree-repository" value={value.repository} disabled={disabled} onChange={(event): void => onChange({ ...value, repository: event.target.value })} placeholder="仓库绝对路径" />
        </Field>
        <div className="flex flex-wrap gap-3">
          <Field className="min-w-40 flex-1">
            <FieldLabel htmlFor="worktree-from">起点提交、分支或标签</FieldLabel>
            <Input id="worktree-from" value={value.from} disabled={disabled} onChange={(event): void => onChange({ ...value, from: event.target.value })} />
          </Field>
          <Field className="min-w-40 flex-1">
            <FieldLabel htmlFor="worktree-name">名称（可选）</FieldLabel>
            <Input
              id="worktree-name"
              value={value.name ?? ''}
              disabled={disabled}
              onChange={(event): void => {
                const next = { ...value }
                if (event.target.value) next.name = event.target.value
                else delete next.name
                onChange(next)
              }}
              placeholder="自动生成"
            />
          </Field>
        </div>
        <p className="text-muted-foreground text-xs">仅检出所选提交，未提交修改留在原目录。请先在项目设置授权仓库及共享 Git 管理目录；创建不会扩大许可。</p>
      </>
    ) : null}
  </div>
)

interface SessionWorktreeModel {
  view: WorktreeView | null
  busy: boolean
  error: string
  readError: string
  run: (action: WorktreeRequest['action']) => Promise<void>
}

const useSessionWorktreeState = (scope: Omit<WorktreeRequest, 'action'>, visible: boolean): SessionWorktreeModel => {
  const access = useResourceAccess(scope.projectId)
  const phase = useWorkbench((state) => state.snapshot?.control?.tasks.find((row) => row.task.conversation?.id === scope.conversationId)?.task.phase)
  const [view, setView] = useState<WorktreeView | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const { scopeId, generation, projectId, conversationId } = scope
  const requestScope = useMemo(() => ({ scopeId, generation, projectId, conversationId }), [scopeId, generation, projectId, conversationId])
  useEffect(() => {
    if (!visible) return
    let active = true
    void desktopClient.sessionWorktree({ ...requestScope, action: 'inspect' }).then(
      (value) => {
        if (active) {
          setView(value)
          setReadError('')
        }
      },
      (error: unknown) => {
        if (active) setReadError(error instanceof Error ? error.message : '工作区读取失败。')
      },
    )
    return (): void => {
      active = false
    }
  }, [requestScope, visible, phase, access])
  const run = async (action: WorktreeRequest['action']): Promise<void> => {
    setBusy(true)
    if (action === 'inspect') setReadError('')
    else setError('')
    try {
      setView(await desktopClient.sessionWorktree({ ...scope, action }))
      setReadError('')
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : '工作区操作失败。'
      if (action === 'inspect') setReadError(message)
      else setError(message)
    } finally {
      setBusy(false)
    }
  }
  return { view, busy, error, readError, run }
}

const SessionWorktreeFacts = ({ view, worktree }: { view: WorktreeView; worktree: NonNullable<WorktreeView['worktree']> }): ReactElement => (
  <>
    <p className="break-all">检出路径：{worktree.path}</p>
    <p className="break-all">分支：{worktree.branch}</p>
    <p className="break-all">baseCommit：{worktree.baseCommit}</p>
    <p role="status">
      {view.status === 'missing' ? '检出缺失' : view.status === 'unavailable' ? '检出不可用' : '检出已核验'}
      {view.message ? ` · ${view.message}` : ''}
    </p>
  </>
)

const SessionWorktreeActions = ({
  view,
  worktree,
  busy,
  onRun,
}: {
  view: WorktreeView
  worktree: NonNullable<WorktreeView['worktree']>
  busy: boolean
  onRun: (action: WorktreeRequest['action']) => void
}): ReactElement => (
  <div className="flex flex-wrap gap-2">
    {view.cwd !== worktree.originalDirectory ? (
      <Button variant="outline" size="sm" disabled={busy} onClick={(): void => onRun('leave')}>
        切换回原目录
      </Button>
    ) : null}
    {view.status === 'ready' && view.cwd !== worktree.path ? (
      <Button variant="outline" size="sm" disabled={busy} onClick={(): void => onRun('enter')}>
        进入 Worktree
      </Button>
    ) : null}
    {view.status === 'missing' ? (
      <Button variant="outline" size="sm" disabled={busy} onClick={(): void => onRun('restore')}>
        恢复已提交的检出
      </Button>
    ) : null}
  </div>
)

const SessionWorktreeView = ({ view, busy, onRun }: { view: WorktreeView; busy: boolean; onRun: (action: WorktreeRequest['action']) => void }): ReactElement => (
  <>
    <p className="break-all">当前路径：{view.cwd ?? '默认授权目录'}</p>
    {!view.worktree && view.message ? <p role="status">{view.message}</p> : null}
    {view.worktree ? (
      <>
        <SessionWorktreeFacts view={view} worktree={view.worktree} />
        <SessionWorktreeActions view={view} worktree={view.worktree} busy={busy} onRun={onRun} />
      </>
    ) : null}
  </>
)

export const SessionWorktree = ({ scope, visible }: { scope: Omit<WorktreeRequest, 'action'>; visible: boolean }): ReactElement | null => {
  const model = useSessionWorktreeState(scope, visible)
  return (
    <section aria-label="会话工作区" className="session-workspace flex min-w-0 flex-col gap-2 border-b text-xs">
      <div className="flex items-center justify-between">
        <span className="font-medium">会话工作区</span>
        <Button
          variant="ghost"
          size="sm"
          disabled={model.busy}
          onClick={(): void => {
            void model.run('inspect')
          }}
        >
          刷新工作区
        </Button>
      </div>
      {model.view ? (
        <SessionWorktreeView
          view={model.view}
          busy={model.busy}
          onRun={(action): void => {
            void model.run(action)
          }}
        />
      ) : null}
      {model.error || model.readError ? (
        <p role="alert" className="text-destructive break-words">
          {model.error || model.readError}
        </p>
      ) : null}
    </section>
  )
}
