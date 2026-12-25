import type { ChildState, TaskState, AgentRole } from '@workspace/shared/tasks'
import type { BrowserHandoff } from '@workspace/shared/capabilities'

export type PiActor = { kind: 'main' } | { kind: 'child'; id: string; attempt: number; role: AgentRole }
export type PiActorState = Readonly<TaskState> & { readonly agent: NonNullable<TaskState['agent']>; readonly browser?: BrowserHandoff | undefined }
export type PiActorChange = Pick<PiActorState, 'browser' | 'phase' | 'agent' | 'messages' | 'usage' | 'reservations' | 'runs' | 'tools' | 'control' | 'children' | 'delegation'>

/** Read one actor session over the root's shared ledger; the projection is never persisted directly. */
export const projectPiActor = (root: TaskState, actor: PiActor): PiActorState => {
  if (!root.agent) throw new Error('Pi session required')
  if (actor.kind === 'main')
    return {
      ...root,
      agent: root.agent,
      ...(root.agent.browser ? { browser: root.agent.browser } : {}),
    }
  const child = root.children.find((row): boolean => row.id === actor.id)
  if (!child?.work || child.attempt !== actor.attempt) throw new Error('Stale child attempt')
  const { delegation: _rootDelegation, ...rootRest } = root
  return {
    ...rootRest,
    phase: child.phase,
    agent: child.work.agent,
    messages: child.work.messages,
    ...(child.work.delegation ? { delegation: child.work.delegation } : {}),
    ...(child.work.browser ? { browser: child.work.browser } : {}),
  }
}

/** Merge only permitted actor fields into one root commit, retaining peer sessions and root identity. */
export const applyPiActorChange = (root: TaskState, actor: PiActor, next: PiActorChange, elapsed: number, summary?: string): TaskState => {
  projectPiActor(root, actor)
  const agent = { ...next.agent, elapsedMs: next.agent.elapsedMs + elapsed }
  if (actor.kind === 'main') {
    const { control: _control, delegation: _delegation, reservations: _reservations, runs: _runs, ...rootRest } = root
    return {
      ...rootRest,
      usage: next.usage,
      ...(next.reservations ? { reservations: next.reservations } : {}),
      ...(next.runs ? { runs: next.runs } : {}),
      tools: next.tools,
      phase: next.phase,
      agent,
      messages: next.messages,
      ...(next.control ? { control: { ...next.control, in_flight: next.tools.some((tool) => !tool.result) } } : {}),
      children: next.children,
      ...(next.delegation ? { delegation: next.delegation } : {}),
    }
  }
  const { reservations: _reservations, runs: _runs, ...rootRest } = root
  const rootChildIds = new Set(root.children.map((child): string => child.id))
  return {
    ...rootRest,
    usage: next.usage,
    ...(next.reservations ? { reservations: next.reservations } : {}),
    ...(next.runs ? { runs: next.runs } : {}),
    tools: next.tools,
    agent: {
      ...root.agent!,
      elapsedMs: root.agent!.elapsedMs + elapsed,
      ...(actor.role === 'browser' ? { inputIds: [...new Set([...root.agent!.inputIds, ...agent.inputIds])] } : {}),
    },
    control: { ...root.control!, in_flight: next.tools.some((tool): boolean => tool.result === null) },
    children: [...root.children, ...next.children.filter((child) => !rootChildIds.has(child.id))].map((child): TaskState['children'][number] => {
      if (child.id !== actor.id) return child
      const { delegation: _workDelegation, browser: _workBrowser, ...workRest } = child.work!
      return {
        ...child,
        phase: next.phase,
        work: {
          ...workRest,
          agent,
          ...(next.delegation ? { delegation: next.delegation } : {}),
          ...(next.browser ? { browser: next.browser } : {}),
          messages: next.messages,
          summary: summary ?? child.work!.summary,
        },
      }
    }),
  }
}

type AgentState = NonNullable<TaskState['agent']>

/** Shared initial state; callers retain role, model, prompt, and fork policy. */
export const initialAgentState = (input: Pick<AgentState, 'mode' | 'sessionId' | 'inputIds' | 'prompt'> & Partial<AgentState>): AgentState => ({
  status: 'idle',
  context: [],
  contextVersion: 0,
  checkpointMessages: 0,
  sources: [],
  pendingInputs: [],
  draft: null,
  corrections: 0,
  elapsedMs: 0,
  notice: '',
  ...input,
})

/** Seal the previous attempt without deciding whether the next activation retains its Session. */
export const childAttempt = (child: ChildState): NonNullable<ChildState['work']>['attempts'][number] => {
  const work = child.work!
  return {
    attempt: child.attempt,
    sessionId: work.agent.sessionId,
    phase: child.phase,
    context: work.agent.context,
    messages: work.messages.slice(work.messageStart),
    agent: work.agent,
    ...(work.activation ? { activation: work.activation } : {}),
  }
}
