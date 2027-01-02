import { useWorkbench } from '../workbench-state.ts'
import { useResourceAccess } from '../resources/resource-catalog.ts'
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import type { ChatScope, CreateWorktree, ProjectWorktreeOptions, WorktreeRequest, WorktreeView } from '@workspace/shared/sessions'
import type { TaskState } from '@workspace/shared/tasks'
import { Check, ChevronDown, FolderGit2, GitBranch, GitBranchPlus } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@workspace/ui/components/command'
import { Popover, PopoverContent, PopoverTrigger } from '@workspace/ui/components/popover'
import { desktopClient } from '../../app/clients/sessions.ts'
import { settleAsync } from '../../app/async-result.ts'
import { ipcErrorMessage } from '../../app/ipc-error.ts'

const worktreeName = (path: string): string =>
  path
    .replace(/[\\/]+$/u, '')
    .split(/[\\/]/u)
    .at(-1) || path

interface WorktreeSelectionProps {
  scope: Pick<ChatScope, 'scopeId' | 'generation' | 'projectId'>
  value: CreateWorktree | undefined
  onChange: (value: CreateWorktree | undefined) => void
  disabled: boolean
  onOptionsAvailableChange?: (available: boolean) => void
}

/** Project checkout, branch picker and automatic slug naming mirror OpenCode's new-worktree flow. */
export const WorktreeSelection = (props: WorktreeSelectionProps): ReactElement | null => {
  const access = useResourceAccess(props.scope.projectId)
  const optionsKey = JSON.stringify([props.scope.scopeId, props.scope.generation, props.scope.projectId, access])
  return <WorktreeSelectionBody key={optionsKey} {...props} />
}

/** Keeps one stable location trigger per scope/access key while loading project Git options for both destinations. */
const WorktreeSelectionBody = ({ scope: { scopeId, generation, projectId }, value, onChange, disabled, onOptionsAvailableChange }: WorktreeSelectionProps): ReactElement | null => {
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState<{ attempt: number; options: ProjectWorktreeOptions | null; error: string } | null>(null)
  const [location, setLocation] = useState({ open: false, search: '' })
  const [picker, setPicker] = useState<{ attempt: number; open: boolean; search: string }>({ attempt, open: false, search: '' })
  const [previousDisabled, setPreviousDisabled] = useState(disabled)
  const current = loaded?.attempt === attempt ? loaded : null
  const pending = current === null
  const retrying = pending && loaded !== null
  const options = current?.options ?? (retrying ? (loaded?.options ?? null) : null)
  const available = options?.status === 'available'
  const readError = current?.error ?? (retrying ? (loaded?.error ?? '') : '')
  const currentPicker = picker.attempt === attempt ? picker : { attempt, open: false, search: '' }
  const pickerOpen = currentPicker.open
  const search = currentPicker.search
  if (previousDisabled !== disabled) {
    setPreviousDisabled(disabled)
    if (disabled) {
      if (location.open || location.search) setLocation({ open: false, search: '' })
      if (picker.open || picker.search) setPicker((previous) => ({ ...previous, open: false, search: '' }))
    }
  }
  if (!available && picker.attempt === attempt && (picker.open || picker.search)) setPicker({ ...picker, open: false, search: '' })
  const locationTriggerRef = useRef<HTMLButtonElement>(null)
  const retryButtonRef = useRef<HTMLButtonElement>(null)
  const restoreLocationFocus = useRef(false)
  const restoreRetryFocus = useRef(false)
  const locationLabelId = useId()
  const locationValueId = useId()
  const branchLabelId = useId()
  const branchValueId = useId()
  useEffect(() => {
    let active = true
    const read = async (): Promise<void> => {
      const outcome = await settleAsync(() => desktopClient.worktreeOptions({ scopeId, generation, projectId }))
      if (!active) return
      if (!outcome.ok) {
        setLoaded({ attempt, options: null, error: ipcErrorMessage(outcome.error, '读取项目 Git 信息失败，请重试。') })
        return
      }
      setLoaded({ attempt, options: outcome.value, error: '' })
    }
    void read()
    return (): void => {
      active = false
    }
  }, [attempt, scopeId, generation, projectId])
  const emitChange = useEffectEvent((next: CreateWorktree | undefined): void => onChange(next))
  useEffect(() => {
    if (!current || !value) return
    if (options?.status !== 'available') {
      emitChange(undefined)
      return
    }
    const repository = options.repository ?? ''
    const branches = [...new Set([...(options.currentBranch ? [options.currentBranch] : []), ...options.branches])]
    const fallback = options.currentBranch || options.branches[0] || 'HEAD'
    const keepSelected = value.from !== '' && (branches.includes(value.from) || (!branches.length && value.from === 'HEAD'))
    const from = keepSelected ? value.from : fallback
    if (value.repository !== repository || value.from !== from) emitChange({ ...value, repository, from })
  }, [current, options, value])
  const reportOptionsAvailable = useEffectEvent((next: boolean): void => onOptionsAvailableChange?.(next))
  useLayoutEffect(() => {
    reportOptionsAvailable(available)
    return (): void => {
      reportOptionsAvailable(false)
    }
  }, [available])
  useEffect(() => {
    if (value || !restoreLocationFocus.current) return
    restoreLocationFocus.current = false
    locationTriggerRef.current?.focus()
  }, [value])
  useEffect(() => {
    if (!current || !restoreRetryFocus.current) return
    restoreRetryFocus.current = false
    if (options?.status === 'available') locationTriggerRef.current?.focus()
    else if (options?.status !== 'not-applicable') retryButtonRef.current?.focus()
  }, [current, options])
  const change = (next: CreateWorktree | undefined): void => {
    if (disabled || (!value && !next)) return
    if (value && !next) restoreLocationFocus.current = true
    onChange(next)
  }
  const closeLocation = (): void => setLocation({ open: false, search: '' })
  const setPickerState = (update: Partial<Pick<typeof currentPicker, 'open' | 'search'>>): void => {
    setPicker((previous) => {
      const base = previous.attempt === attempt ? previous : { attempt, open: false, search: '' }
      return { ...base, ...update }
    })
  }
  const closePicker = (): void => setPickerState({ open: false, search: '' })
  if (pending && !retrying) {
    return value ? (
      <div className="worktree-selection">
        <div className="worktree-location-details">
          <p role="status" className="worktree-location-note">
            正在读取项目 Git 信息…
          </p>
        </div>
      </div>
    ) : null
  }
  if (!retrying && options?.status === 'not-applicable') return null
  if (retrying || !options || options.status !== 'available') {
    const reason = readError || options?.reason || ''
    return (
      <div className="worktree-selection">
        <div className="worktree-location-details">
          <div className="worktree-location-unavailable">
            <p role="status" className="worktree-location-hint">
              {retrying ? '正在重试读取项目 Git 信息…' : `Git Worktree 暂不可用，仍可在原文件夹中新建会话。${reason ? ` ${reason}` : ''}`}
            </p>
            <Button
              ref={retryButtonRef}
              type="button"
              variant="outline"
              size="sm"
              className="worktree-location-retry"
              aria-busy={retrying || undefined}
              aria-disabled={retrying || undefined}
              onClick={(): void => {
                if (retrying) return
                closePicker()
                restoreRetryFocus.current = true
                setAttempt((count) => count + 1)
              }}
            >
              {retrying ? '正在重试…' : '重试'}
            </Button>
          </div>
        </div>
      </div>
    )
  }
  const locationSubtitle = options.repository ? `${options.repository} · 当前分支 ${options.currentBranch ?? '（游离 HEAD）'}` : '项目当前检出，保留本地修改'
  const branches = [...new Set([...(options.currentBranch ? [options.currentBranch] : []), ...options.branches])]
  const locationOpen = !disabled && location.open
  const branchOpen = !disabled && available && pickerOpen
  return (
    <div className="worktree-selection">
      <div className="worktree-location-row">
        <span id={locationLabelId} className="sr-only">
          会话工作区
        </span>
        <Popover
          open={locationOpen}
          onOpenChange={(open): void => {
            if (disabled) return
            if (open) setLocation((previous) => ({ ...previous, open }))
            else closeLocation()
          }}
        >
          <PopoverTrigger asChild>
            <Button
              ref={locationTriggerRef}
              type="button"
              variant="ghost"
              size="sm"
              className="worktree-location-trigger"
              aria-labelledby={`${locationLabelId} ${locationValueId}`}
              aria-haspopup="listbox"
              aria-expanded={locationOpen}
              disabled={disabled}
            >
              {value ? <GitBranchPlus aria-hidden="true" /> : <FolderGit2 aria-hidden="true" />}
              <span id={locationValueId} className="worktree-trigger-label">
                {value ? '新 Git worktree' : '原工作目录'}
              </span>
              <ChevronDown aria-hidden="true" className="worktree-trigger-chevron" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" sideOffset={6} className="worktree-location-popover">
            <Command label="搜索位置" shouldFilter className="worktree-picker-command">
              <CommandInput
                autoFocus
                aria-label="搜索位置"
                placeholder="搜索位置…"
                value={location.search}
                onValueChange={(next): void => setLocation((previous) => ({ ...previous, search: next }))}
                onKeyDown={(event): void => {
                  if (event.key !== 'Escape') return
                  event.preventDefault()
                  event.stopPropagation()
                  closeLocation()
                }}
                className="worktree-picker-search-input"
              />
              <CommandList label="位置列表" className="worktree-location-list">
                <CommandEmpty className="worktree-picker-empty">无匹配位置</CommandEmpty>
                <CommandItem
                  value="location:main-checkout"
                  keywords={[options?.repository ?? '', options?.currentBranch ?? '', '原工作目录']}
                  className="worktree-picker-option"
                  aria-current={!value ? 'true' : undefined}
                  onSelect={(): void => {
                    if (disabled) {
                      closeLocation()
                      return
                    }
                    closeLocation()
                    change(undefined)
                  }}
                >
                  <span className="worktree-picker-option-main">
                    <span className="worktree-picker-option-title">原工作目录</span>
                    <span className="worktree-picker-option-subtitle">{locationSubtitle}</span>
                  </span>
                  {!value ? <Check aria-hidden="true" className="worktree-picker-check" /> : null}
                </CommandItem>
                <CommandItem
                  value="location:new-worktree"
                  keywords={['新 Git worktree', 'worktree']}
                  className="worktree-picker-option"
                  aria-current={value ? 'true' : undefined}
                  onSelect={(): void => {
                    if (disabled) {
                      closeLocation()
                      return
                    }
                    closeLocation()
                    if (value) return
                    change({ repository: '', from: '' })
                  }}
                >
                  <span className="worktree-picker-option-main">
                    <span className="worktree-picker-option-title">新 Git worktree</span>
                    <span className="worktree-picker-option-subtitle">从项目检出创建，名称自动生成</span>
                  </span>
                  {value ? <Check aria-hidden="true" className="worktree-picker-check" /> : null}
                </CommandItem>
                {options.worktrees.length ? (
                  <CommandGroup heading={`已有 Worktree：${options.worktrees.length} 个`} className="worktree-location-group">
                    {options.worktrees.map((path) => (
                      <CommandItem key={path} value={`location:existing-worktree:${path}`} keywords={[worktreeName(path), path]} disabled className="worktree-picker-option">
                        <span className="worktree-picker-option-main">
                          <span className="worktree-picker-option-title">{worktreeName(path)}</span>
                          <span className="worktree-picker-option-subtitle">{path}</span>
                        </span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ) : (
                  <CommandGroup heading="已有 Worktree：0 个" className="worktree-location-group">
                    <CommandItem value="location:existing-worktree:none" keywords={['暂无已有 Worktree', '已有 Worktree：0 个', '0 个']} disabled className="worktree-picker-option">
                      <span className="worktree-picker-option-main">
                        <span className="worktree-picker-option-subtitle">暂无已有 Worktree</span>
                      </span>
                    </CommandItem>
                  </CommandGroup>
                )}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
        {value ? (
          <>
            <span id={branchLabelId} className="sr-only">
              起点分支
            </span>
            <Popover
              open={branchOpen}
              onOpenChange={(open): void => {
                if (disabled || !available) return
                setPickerState(open ? { open } : { open: false, search: '' })
              }}
            >
              <PopoverTrigger asChild>
                <Button
                  id="worktree-from-trigger"
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="worktree-branch-trigger"
                  aria-labelledby={`${branchLabelId} ${branchValueId}`}
                  aria-haspopup="listbox"
                  aria-expanded={branchOpen}
                  title={value.from ? `从 ${value.from}` : '选择起点分支'}
                  disabled={disabled || !available}
                >
                  <GitBranch aria-hidden="true" />
                  <span id={branchValueId} className="worktree-trigger-label">
                    {value.from ? `从 ${value.from}` : '选择起点分支'}
                  </span>
                  <ChevronDown aria-hidden="true" className="worktree-trigger-chevron" />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" sideOffset={6} className="worktree-picker-popover">
                <Command label="搜索分支" shouldFilter className="worktree-picker-command">
                  <CommandInput
                    autoFocus
                    aria-label="搜索分支"
                    placeholder="搜索分支…"
                    value={search}
                    onValueChange={(next): void => setPickerState({ search: next })}
                    onKeyDown={(event): void => {
                      if (event.key !== 'Escape') return
                      event.preventDefault()
                      event.stopPropagation()
                      closePicker()
                    }}
                    className="worktree-picker-search-input"
                  />
                  <CommandList label="分支列表" className="worktree-picker-list">
                    <CommandEmpty className="worktree-picker-empty">无匹配分支</CommandEmpty>
                    {search === '' ? (
                      <CommandItem
                        value="use-main-checkout"
                        className="worktree-picker-option"
                        onSelect={(): void => {
                          if (disabled || !available) {
                            closePicker()
                            return
                          }
                          closePicker()
                          change(undefined)
                        }}
                      >
                        <span className="worktree-picker-option-title">使用主检出</span>
                        <span className="worktree-picker-option-meta">{options?.currentBranch ?? '（游离 HEAD）'}</span>
                      </CommandItem>
                    ) : null}
                    {branches.map((branch): ReactElement => (
                      <CommandItem
                        key={branch}
                        value={`branch:${branch}`}
                        keywords={[branch]}
                        className="worktree-picker-option"
                        aria-current={value.from === branch ? 'true' : undefined}
                        onSelect={(): void => {
                          if (disabled || !available) {
                            closePicker()
                            return
                          }
                          closePicker()
                          onChange({ ...value, from: branch })
                        }}
                      >
                        <span className="worktree-picker-option-title">{branch}</span>
                        {value.from === branch ? <Check aria-hidden="true" className="worktree-picker-check" /> : null}
                      </CommandItem>
                    ))}
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>
          </>
        ) : null}
      </div>
      {value ? (
        <div className="worktree-location-details">
          <p className="worktree-location-note">Worktree 名称自动生成；仅检出所选分支，未提交修改留在原目录。</p>
        </div>
      ) : null}
    </div>
  )
}

interface SessionWorktreeModel {
  view: WorktreeView | null
  phase: TaskState['phase'] | undefined
  phaseError: string
  busy: boolean
  error: string
  readError: string
  run: (action: WorktreeRequest['action']) => Promise<void>
  retryPhase: () => void
}

interface SessionWorktreeScope extends Omit<WorktreeRequest, 'action'> {
  taskId?: string
}

interface PhaseReadState {
  key: string
  attempt: number
  status: 'pending' | 'success' | 'error' | 'snapshot'
  phase: TaskState['phase'] | undefined
  error: string
  snapshotPhase: TaskState['phase'] | undefined
}

const useSessionWorktreeState = (scope: SessionWorktreeScope, visible: boolean): SessionWorktreeModel => {
  const { scopeId, generation, projectId, conversationId, taskId: scopeTaskId } = scope
  const scopeKey = JSON.stringify([scopeId, generation, projectId, conversationId])
  const access = useResourceAccess(projectId)
  const entryTaskId = useWorkbench((state) => {
    const snapshot = state.snapshot
    if (snapshot?.scopeId !== scopeId || snapshot.generation !== generation) return undefined
    return snapshot.sessions.entries.find((row) => row.id === conversationId)?.taskId
  })
  const phaseTaskId = entryTaskId ?? scopeTaskId
  const snapshotPhase = useWorkbench((state) => {
    const snapshot = state.snapshot
    if (snapshot?.scopeId !== scopeId || snapshot.generation !== generation || !phaseTaskId) return undefined
    return snapshot.control?.tasks.find((row) => row.task.task_id === phaseTaskId && row.task.conversation?.id === conversationId)?.task.phase
  })
  const phaseKey = phaseTaskId ? `${scopeKey}:${phaseTaskId}` : ''
  const [phaseRead, setPhaseRead] = useState<PhaseReadState | null>(null)
  const [phaseCycle, setPhaseCycle] = useState({ scopeKey, visible, attempt: 0 })
  const phaseContextChanged = phaseCycle.scopeKey !== scopeKey || phaseCycle.visible !== visible
  const phaseAttempt = phaseContextChanged && (phaseCycle.scopeKey !== scopeKey || !visible) ? phaseCycle.attempt + 1 : phaseCycle.attempt
  if (phaseContextChanged) setPhaseCycle({ scopeKey, visible, attempt: phaseAttempt })
  const phaseRequestId = useRef(0)
  const snapshotPhaseRef = useRef(snapshotPhase)
  useLayoutEffect(() => {
    snapshotPhaseRef.current = snapshotPhase
  }, [snapshotPhase])
  const [view, setView] = useState<WorktreeView | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const requestId = useRef(0)
  const runId = useRef(0)
  const busyRef = useRef(false)
  const pendingInspect = useRef(false)
  const [inspectSequence, setInspectSequence] = useState(0)
  const previousScope = useRef(scopeKey)
  if (!visible || !phaseKey) {
    if (phaseRead) setPhaseRead(null)
  } else if (!phaseRead || phaseRead.key !== phaseKey || phaseRead.attempt !== phaseAttempt) {
    setPhaseRead({ key: phaseKey, attempt: phaseAttempt, status: 'pending', phase: undefined, error: '', snapshotPhase })
  } else if (phaseRead.snapshotPhase !== snapshotPhase && phaseRead.status !== 'pending') {
    setPhaseRead({ key: phaseKey, attempt: phaseAttempt, status: 'snapshot', phase: undefined, error: '', snapshotPhase })
  }
  useEffect(() => {
    if (previousScope.current === scopeKey) return
    previousScope.current = scopeKey
    requestId.current += 1
    runId.current += 1
    busyRef.current = false
    pendingInspect.current = false
    setView(null)
    setBusy(false)
    setError('')
    setReadError('')
  }, [scopeKey])
  useEffect(() => {
    if (!visible || !phaseTaskId || !phaseKey) {
      phaseRequestId.current += 1
      return
    }
    const key = phaseKey
    const attempt = phaseAttempt
    const snapshotAtStart = snapshotPhaseRef.current
    const request = ++phaseRequestId.current
    let active = true
    const read = async (): Promise<void> => {
      const outcome = await settleAsync(() => desktopClient.getTaskView({ scopeId, generation, taskId: phaseTaskId }))
      if (!active || request !== phaseRequestId.current) return
      if (snapshotPhaseRef.current !== snapshotAtStart) {
        const latestSnapshotPhase = snapshotPhaseRef.current
        setPhaseRead({ key, attempt, status: 'snapshot', phase: undefined, error: '', snapshotPhase: latestSnapshotPhase })
        return
      }
      if (!outcome.ok) {
        setPhaseRead({
          key,
          attempt,
          status: 'error',
          phase: undefined,
          error: ipcErrorMessage(outcome.error, '任务状态读取失败，请重试。'),
          snapshotPhase: snapshotAtStart,
        })
        return
      }
      const row = outcome.value.tasks.find((item) => item.task.task_id === phaseTaskId)
      if (!row) {
        setPhaseRead({ key, attempt, status: 'error', phase: undefined, error: '未找到任务状态。', snapshotPhase: snapshotAtStart })
        return
      }
      setPhaseRead({ key, attempt, status: 'success', phase: row.task.phase, error: '', snapshotPhase: snapshotAtStart })
    }
    void read()
    return (): void => {
      active = false
      if (request === phaseRequestId.current) phaseRequestId.current += 1
    }
  }, [visible, phaseKey, phaseTaskId, phaseAttempt, scopeId, generation])
  const currentPhaseRead = phaseRead?.key === phaseKey && phaseRead.attempt === phaseAttempt ? phaseRead : null
  const phase =
    currentPhaseRead?.status === 'error'
      ? undefined
      : currentPhaseRead?.status === 'success'
        ? currentPhaseRead.snapshotPhase === snapshotPhase
          ? currentPhaseRead.phase
          : snapshotPhase
        : currentPhaseRead?.status === 'pending' && currentPhaseRead.snapshotPhase === snapshotPhase
          ? undefined
          : snapshotPhase
  const phaseError = visible && currentPhaseRead?.status === 'error' ? currentPhaseRead.error : ''
  useEffect(() => {
    if (!visible) {
      pendingInspect.current = false
      return
    }
    if (busyRef.current) {
      pendingInspect.current = true
      return
    }
    pendingInspect.current = false
    let active = true
    const request = ++requestId.current
    void desktopClient.sessionWorktree({ scopeId, generation, projectId, conversationId, action: 'inspect' }).then(
      (value) => {
        if (active && request === requestId.current) {
          setView(value)
          setReadError('')
          setError('')
        }
      },
      (error: unknown) => {
        if (active && request === requestId.current) {
          setView(null)
          setReadError(ipcErrorMessage(error, '会话工作区信息读取失败，请重试。'))
          setError('')
        }
      },
    )
    return (): void => {
      active = false
    }
  }, [scopeKey, visible, access, scopeId, generation, projectId, conversationId, inspectSequence])
  const run = async (action: WorktreeRequest['action']): Promise<void> => {
    if (action === 'inspect') setPhaseCycle((current) => ({ ...current, attempt: current.attempt + 1 }))
    const token = ++runId.current
    const request = ++requestId.current
    busyRef.current = true
    setBusy(true)
    if (action === 'inspect') {
      setReadError('')
      setError('')
    } else setError('')
    const outcome = await settleAsync(() => desktopClient.sessionWorktree({ scopeId, generation, projectId, conversationId, action }))
    if (token !== runId.current) return
    if (request === requestId.current) {
      if (outcome.ok) {
        setView(outcome.value)
        setReadError('')
        setError('')
      } else {
        const message = ipcErrorMessage(outcome.error, '会话工作区操作失败，请刷新后重试。')
        if (action === 'inspect') {
          setView(null)
          setReadError(message)
          setError('')
        } else setError(message)
      }
    }
    busyRef.current = false
    setBusy(false)
    if (pendingInspect.current) {
      pendingInspect.current = false
      setInspectSequence((count) => count + 1)
    }
  }
  const retryPhase = (): void => setPhaseCycle((current) => ({ ...current, attempt: current.attempt + 1 }))
  return { view, phase, phaseError, busy, error, readError, run, retryPhase }
}

const SessionWorktreeFacts = ({ view, worktree }: { view: WorktreeView; worktree: NonNullable<WorktreeView['worktree']> }): ReactElement => (
  <>
    <p className="break-all">检出路径：{worktree.path}</p>
    <p className="break-all">分支：{worktree.branch}</p>
    <p className="break-all">baseCommit：{worktree.baseCommit}</p>
    <p role="status">
      {view.status === 'missing' ? '检出缺失' : view.status === 'unavailable' ? '检出不可用' : '检出可用'}
      {view.message ? ` · ${view.message}` : ''}
    </p>
  </>
)

const SessionWorktreeActions = ({
  view,
  worktree,
  phase,
  busy,
  onRun,
}: {
  view: WorktreeView
  worktree: NonNullable<WorktreeView['worktree']>
  phase: TaskState['phase'] | undefined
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
    {view.status === 'ready' && (phase === 'completed' || phase === 'cancelled') ? (
      <Button variant="destructive" size="sm" disabled={busy} onClick={(): void => onRun('remove')}>
        移除 Worktree
      </Button>
    ) : null}
  </div>
)

const SessionWorktreeView = ({
  view,
  phase,
  busy,
  onRun,
}: {
  view: WorktreeView
  phase: TaskState['phase'] | undefined
  busy: boolean
  onRun: (action: WorktreeRequest['action']) => void
}): ReactElement => (
  <>
    <p className="break-all">当前路径：{view.cwd ?? '默认授权目录'}</p>
    {!view.worktree && view.message ? <p role="status">{view.message}</p> : null}
    {view.worktree ? (
      <>
        <SessionWorktreeFacts view={view} worktree={view.worktree} />
        <SessionWorktreeActions view={view} worktree={view.worktree} phase={phase} busy={busy} onRun={onRun} />
      </>
    ) : null}
  </>
)

export const SessionWorktree = ({ scope, visible }: { scope: SessionWorktreeScope; visible: boolean }): ReactElement | null => {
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
          phase={model.phase}
          busy={model.busy}
          onRun={(action): void => {
            void model.run(action)
          }}
        />
      ) : null}
      {model.phaseError ? (
        <div role="alert" className="text-destructive flex flex-wrap items-center gap-2">
          <span className="break-words">{model.phaseError}</span>
          <Button type="button" variant="link" size="sm" onClick={model.retryPhase}>
            重试读取任务状态
          </Button>
        </div>
      ) : null}
      {model.error || model.readError ? (
        <p role="alert" className="text-destructive break-words">
          {model.error || model.readError}
        </p>
      ) : null}
    </section>
  )
}
