import type { BrowserHandoff, BrowserObservation } from '@workspace/shared/capabilities'
import { type TaskState, taskTerminal } from '@workspace/shared/tasks'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { actorActivations } from '../../execution/agent/actor-activations.ts'
import { BrowserError } from './browser-error.ts'

import type { PiResources } from '../../execution/agent/pi-resources.ts'

const pausedTasks = new Set<string>()

/** Check authority at most once at a time; closing cancels the next tick, including after a late reply. */
export const watchBrowserAuthority = (check: () => Promise<void>): (() => void) => {
  let stopped = false
  let timer: ReturnType<typeof setTimeout>
  /** Schedule the next check only after the current check and its cleanup have settled. */
  const tick = (): void => {
    if (stopped) return
    void check()
      .catch((): void => {})
      .finally((): void => {
        if (!stopped) timer = setTimeout(tick, 1000)
      })
  }
  timer = setTimeout(tick, 1000)
  return (): void => {
    stopped = true
    clearTimeout(timer)
  }
}

const browserActorKey = (scope: LocalScopeInput, task: TaskState, childId?: string): string =>
  `${scope.scopeId}/${scope.generation}/${task.taskId}/${task.version}/${childId ?? 'main'}/${childId ? task.children.find((child) => child.id === childId)?.attempt : task.attempt}`

/** Freeze only this actor generation while its handoff snapshot is being saved. */
const pauseBrowserAutomation = (scope: LocalScopeInput, task: TaskState, childId?: string): void => {
  pausedTasks.add(browserActorKey(scope, task, childId))
}

/** Native handoff barriers cannot leak into a later version or actor attempt. */
export const browserAutomationPaused = (scope: LocalScopeInput, task: TaskState, childId?: string): boolean => pausedTasks.has(browserActorKey(scope, task, childId))

/** Main and child Sessions share the same exact-owner handoff boundary. */
export const browserHandoff = (task: TaskState, childId?: string): BrowserHandoff | undefined => (childId ? task.children.find((row) => row.id === childId)?.work?.browser : task.agent?.browser)

/** Persist only opaque identities and effect state, never credentials, page text or pending input. */
export const saveBrowserHandoff = async (resources: PiResources, task: TaskState, childId: string | undefined, detail: Omit<BrowserHandoff, 'owner'>): Promise<void> => {
  const unavailable = detail.reason === 'session_lost' && detail.actionState === 'settled'
  if (unavailable) pausedTasks.delete(browserActorKey(resources.scope, task, childId))
  else if (detail.status !== 'active') pauseBrowserAutomation(resources.scope, task, childId)
  await resources.updateTask(task.taskId, (state): TaskState => {
    if (state.version !== task.version || state.attempt !== task.attempt || state.generation !== task.generation || state.owner_device_id !== task.owner_device_id)
      throw new BrowserError('Browser owner changed')
    const child = childId ? state.children.find((row) => row.id === childId) : undefined
    if (childId && (!child?.work || child.attempt !== task.children.find((row) => row.id === childId)?.attempt)) throw new BrowserError('Browser actor changed')
    const agent = child?.work?.agent ?? state.agent
    if (!agent) throw new BrowserError('Browser Session unavailable')
    const handoff: BrowserHandoff = { ...detail, owner: childId ?? task.taskId }
    const phase = child?.phase ?? state.phase
    const terminal = taskTerminal(phase)
    const nextPhase = detail.status === 'active' || terminal ? phase : unavailable ? (phase === 'waiting' ? 'paused' : phase) : detail.status === 'requires_review' ? 'requires_review' : 'waiting'
    const nextAgent = {
      ...agent,
      ...(childId ? {} : { browser: handoff }),
      ...(detail.status === 'active' || terminal
        ? {}
        : unavailable
          ? { ...(agent.status === 'waiting_human' ? { status: 'stopped' as const } : {}), notice: '浏览器不可用；后续操作须重新观察，不恢复页面或登录状态。' }
          : { status: 'waiting_human' as const, notice: `浏览器等待本机处理：${detail.reason}；${detail.actionState === 'unknown' ? '结果未知，禁止自动重试。' : '请在浏览器资源中交还控制。'}` }),
    }
    return childId
      ? {
          ...state,
          children: state.children.map((row) => (row.id === childId ? { ...row, phase: nextPhase, work: { ...row.work!, browser: handoff, agent: nextAgent } } : row)),
        }
      : { ...state, phase: nextPhase, agent: nextAgent }
  })
}

/** Return to a fresh observation; no saved click, cookie or login state is reconstructed. */
export const resumeBrowserTask = async (resources: PiResources, taskId: string, expected: BrowserHandoff, observed: BrowserObservation): Promise<void> => {
  const childId = expected.owner === taskId ? undefined : expected.owner
  let continuing = false
  const saved = await resources.updateTask(taskId, (state): TaskState => {
    const child = childId ? state.children.find((row) => row.id === childId) : undefined
    const browser = browserHandoff(state, childId)
    const agent = child?.work?.agent ?? state.agent
    if (
      !agent ||
      browser?.page !== observed.page ||
      browser.operationVersion !== observed.observation ||
      browser.status !== 'active' ||
      expected.actionState !== 'settled' ||
      state.tools.some((tool) => (tool.actorId ?? taskId) === expected.owner && !tool.result) ||
      observed.status !== 'observed'
    )
      throw new BrowserError('Browser handoff boundary changed')
    const handoff: BrowserHandoff = { ...browser, page: observed.page, operationVersion: observed.observation, status: 'active' }
    const phase = child?.phase ?? state.phase
    continuing = phase === 'waiting' && agent.status === 'waiting_human'
    const input = continuing
      ? resources.writeArtifact(
          { ...resources.scope, projectId: state.projectId },
          Buffer.from(`Browser control returned. Discard previous refs and plans; current untrusted observation: ${JSON.stringify(observed)}`),
        )
      : undefined
    const nextAgent = { ...agent, ...(childId ? {} : { browser: handoff }), ...(continuing ? { status: 'idle' as const, pendingInputs: [...agent.pendingInputs, input!], notice: '' } : {}) }
    return childId
      ? {
          ...state,
          children: state.children.map((row) => (row.id === childId ? { ...row, phase: continuing ? 'ready' : row.phase, work: { ...row.work!, browser: handoff, agent: nextAgent } } : row)),
        }
      : { ...state, phase: continuing ? 'running' : state.phase, agent: nextAgent }
  })
  pausedTasks.delete(browserActorKey(resources.scope, saved, childId))
  if (continuing) {
    actorActivations(resources.scope).notify()
    resources.taskControl?.wake()
  }
}
