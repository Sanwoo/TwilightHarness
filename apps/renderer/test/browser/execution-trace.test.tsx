import { act } from 'react'
import { expect, test } from 'vitest'
import { toast } from 'sonner'
import { page, userEvent } from 'vitest/browser'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import type { ConversationTurnDisplay } from '@workspace/shared/resources'
import type { ApprovalPolicyFact, OperationApproval, TaskCommand, TaskViewRow, TodoItem, TurnExecution, TurnOutcome, UserQuestionState } from '@workspace/shared/tasks'
import type { TraceStatusKind } from '@workspace/ui/components/trace'
import { clickButton, mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import { ExecutionActivity } from '../../src/workbench/execution/execution-activity.tsx'
import { ModelRetryStatus } from '../../src/workbench/execution/model-retry-status.tsx'
import { OperationApprovalPanel } from '../../src/workbench/execution/operation-approvals.tsx'
import { PlanReview } from '../../src/workbench/execution/plan-review.tsx'
import { TodoList } from '../../src/workbench/execution/todo-list.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'trace-scope', generation: 'one', projectId: 'project', taskId: 'task' }

const taskRow = (phase: TaskViewRow['task']['phase'] = 'completed', overrides: Partial<TaskViewRow['task']> = {}): TaskViewRow => ({
  task: {
    task_id: scope.taskId,
    project_id: scope.projectId,
    task_version: 1,
    revision: 1,
    attempt: 1,
    phase,
    owner_device_id: 'owner',
    question_id: null,
    project_version: 1,
    ...overrides,
  },
  current_project_version: 1,
})

const displayTurn = (overrides: Partial<ConversationTurnDisplay> = {}): ConversationTurnDisplay => ({
  id: 'turn-old',
  taskId: 'old-task',
  taskVersion: 1,
  attempt: 1,
  revision: 1,
  order: 0,
  phase: 'completed',
  elapsedMs: 1200,
  toolCount: 0,
  completedTools: 0,
  preview: '旧轮',
  ...overrides,
})

const turnExecution = (overrides: Partial<TurnExecution> = {}): TurnExecution => ({
  sessionId: 'session',
  turnId: 'turn',
  status: 'idle',
  stepCount: 0,
  ...overrides,
})

const planQuestion = (overrides: Partial<UserQuestionState> = {}): UserQuestionState => ({
  questionId: 'plan-question',
  sessionId: 'session',
  taskId: 'task',
  version: 1,
  callId: 'call',
  tool: 'exit_plan_mode',
  status: 'open',
  questions: [{ id: 'plan', question: '确认计划', detail: '# 计划\n\n步骤一' }],
  createdAt: 1,
  ...overrides,
})

const approval = (overrides: Partial<OperationApproval> = {}): OperationApproval => ({
  kind: 'operation-approval',
  id: 'approval-1',
  projectId: 'project',
  conversationId: 'session',
  sessionId: 'session',
  taskId: 'task',
  taskVersion: 1,
  actorId: 'actor',
  attempt: 1,
  turnId: 'turn',
  stepId: 'step',
  callId: 'call-1',
  toolId: 'shell',
  toolName: 'bash',
  arguments: { command: 'rm -rf build' },
  request: {
    operation: '运行命令',
    target: 'build',
    scope: '当前工作区',
    permissions: ['shell'],
    reason: '清理构建产物',
    execution: {
      executable: 'bash',
      args: ['-c', 'rm -rf build'],
      cwd: '/tmp/project',
      policy: { mode: 'workspace-write', workspaceRoot: '/tmp/project', additionalWritableRoots: [] },
      timeoutMs: 1000,
      pty: false,
    },
  },
  bindingHash: 'b'.repeat(64),
  askedAt: 1,
  ...overrides,
})

const policy = (overrides: Partial<ApprovalPolicyFact> = {}): ApprovalPolicyFact => ({
  id: 'policy-1',
  sessionId: 'session',
  policy: 'ask',
  preset: 'workspace-write',
  source: 'user',
  at: 1,
  parentSessionId: null,
  ...overrides,
})

test('plan review renders Trace status, expands the raw plan and keeps decision controls outside the trace', async () => {
  const sent: TaskCommand['action'][] = []
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <PlanReview
          question={planQuestion()}
          disabled={false}
          send={async (action) => {
            sent.push(action)
            return true
          }}
        />,
      ),
    )
    const status = fixture.container.querySelector('[data-slot="trace-status"][role="status"]')
    expect(status?.textContent).toBe('计划等待评审')
    expect(status?.getAttribute('data-status')).toBe('pending')
    expect(fixture.container.querySelector('[data-slot="trace-line"]')?.getAttribute('data-status')).toBe('pending')
    expect(fixture.container.querySelector('[data-slot="trace-title"]')?.textContent).toBe('计划评审')
    expect(getComputedStyle(fixture.container.querySelector<HTMLElement>('[data-slot="trace-line"] > div')!).rowGap).toBe('12px')
    expect(getComputedStyle(fixture.container.querySelector<HTMLElement>('.parameter-form')!).rowGap).toBe('20px')
    const trigger = page.getByRole('button', { name: '查看计划原文', exact: true })
    expect(trigger.element().getAttribute('aria-expanded')).toBe('false')
    const planContent = fixture.container.querySelector('[data-slot="trace-collapsible-content"]')!
    expect(planContent.hasAttribute('hidden')).toBe(true)
    expect(planContent.querySelector('[data-slot="code-block-content"]')).toBeNull()
    await clickButton('查看计划原文')
    expect(trigger.element().getAttribute('aria-expanded')).toBe('true')
    expect(planContent.hasAttribute('hidden')).toBe(false)
    const rawPlan = planContent.querySelector<HTMLElement>('[data-slot="code-block-content"]')
    expect(rawPlan?.textContent).toBe('# 计划\n\n步骤一')
    expect(rawPlan?.getAttribute('aria-label')).toBe('计划原文')
    expect(getComputedStyle(rawPlan!).whiteSpace).toBe('pre-wrap')
    expect(rawPlan!.getBoundingClientRect().height).toBeGreaterThan(0)
    await clickButton('查看计划原文')
    expect(trigger.element().getAttribute('aria-expanded')).toBe('false')
    expect(planContent.hasAttribute('hidden')).toBe(true)

    const approve = page.getByRole('button', { name: '批准计划', exact: true }).element() as HTMLButtonElement
    const decisionControls: Element[] = [
      approve,
      page.getByRole('button', { name: '继续规划', exact: true }).element(),
      page.getByRole('button', { name: '关闭评审', exact: true }).element(),
      fixture.container.querySelector('textarea')!,
    ]
    const traces = [...fixture.container.querySelectorAll('[data-slot="trace"]')]
    expect(traces.length).toBeGreaterThan(0)
    for (const control of decisionControls) {
      expect(traces.some((trace) => trace.contains(control))).toBe(false)
    }
    await act(async () => {
      await userEvent.click(approve)
    })
    await expect.poll(() => sent.length).toBe(1)
    expect(sent[0]).toMatchObject({ kind: 'submit_form', form: 'plan-question', values: { answers: [{ id: 'plan', selected: ['approve'] }] } })

    await settleBrowserTest(() => fixture.root.render(<PlanReview question={planQuestion({ status: 'skipped' })} disabled send={async () => true} />))
    expect(fixture.container.querySelector('[data-slot="trace-status"]')?.textContent).toBe('评审已关闭，等待后续输入')
    expect(fixture.container.querySelector('[data-slot="trace-status"]')?.getAttribute('data-status')).toBe('cancelled')
  } finally {
    await fixture.dispose()
  }
})

test('answered plan review keeps keep-planning in an ended non-spinning state', async () => {
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() =>
      fixture.root.render(<PlanReview question={planQuestion({ status: 'answered', answer: { answers: [{ id: 'plan', selected: ['keep-planning'] }] } })} disabled send={async () => true} />),
    )
    const status = fixture.container.querySelector('[data-slot="trace-status"][role="status"]')
    expect(status?.textContent).toBe('已选择继续规划')
    expect(status?.getAttribute('data-status')).toBe('success')
    expect(fixture.container.querySelector('[data-slot="trace-line"]')?.getAttribute('data-status')).toBe('success')
    expect(fixture.container.querySelector('[data-slot="trace-icon"] svg')?.classList.contains('motion-safe:animate-spin')).toBe(false)
    expect(page.getByRole('button', { name: '批准计划', exact: true }).query()).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('execution activity maps phase and outcome to trace statuses without hiding review errors', async () => {
  const fixture = mountBrowserTest()
  const cases: Array<{
    phase: ConversationTurnDisplay['phase']
    outcome?: TurnOutcome
    status?: TurnExecution['status']
    expected: TraceStatusKind
    label: string
    spinning: boolean
  }> = [
    { phase: 'completed', outcome: 'completed', expected: 'success', label: '已回复', spinning: false },
    { phase: 'completed', outcome: 'tool_completed', expected: 'success', label: '已完成工作', spinning: false },
    { phase: 'requires_review', outcome: 'length', expected: 'error', label: '达到输出上限', spinning: false },
    { phase: 'requires_review', outcome: 'empty', expected: 'error', label: '未产生回复', spinning: false },
    { phase: 'requires_review', outcome: 'error', expected: 'error', label: '执行失败', spinning: false },
    { phase: 'requires_review', outcome: 'interrupted', expected: 'error', label: '执行已中断', spinning: false },
    { phase: 'requires_review', expected: 'error', label: '需要核验', spinning: false },
    { phase: 'cancelled', outcome: 'interrupted', expected: 'cancelled', label: '执行已中断', spinning: false },
    { phase: 'cancelled', outcome: 'aborted', expected: 'cancelled', label: '本轮已取消', spinning: false },
    { phase: 'cancelled', outcome: 'cancelled', expected: 'cancelled', label: '已停止', spinning: false },
    { phase: 'paused', outcome: 'blocked', expected: 'pending', label: '执行已暂停', spinning: false },
    { phase: 'completed', outcome: 'forked', expected: 'pending', label: '于分支截点结束', spinning: false },
    { phase: 'paused', expected: 'pending', label: '已暂停', spinning: false },
    { phase: 'ready', expected: 'pending', label: '待执行', spinning: false },
    { phase: 'waiting', expected: 'pending', label: '等待回答', spinning: false },
    { phase: 'running', expected: 'running', label: '执行中', spinning: true },
    { phase: 'running', status: 'stopping', expected: 'running', label: '正在收敛', spinning: true },
  ]
  try {
    for (const item of cases) {
      const execution =
        item.outcome || item.status
          ? turnExecution({
              ...(item.status === undefined ? {} : { status: item.status }),
              ...(item.outcome === undefined ? {} : { outcome: item.outcome }),
            })
          : undefined
      await settleBrowserTest(() =>
        fixture.root.render(
          <ExecutionActivity
            scope={scope}
            row={taskRow(item.phase)}
            connected
            disabled={false}
            send={async () => true}
            turn={displayTurn({ phase: item.phase, ...(execution === undefined ? {} : { execution }) })}
          />,
        ),
      )
      expect(fixture.container.querySelector('[data-slot="trace-line"]')?.getAttribute('data-status')).toBe(item.expected)
      expect(fixture.container.querySelector('[data-slot="trace-icon"]')?.getAttribute('data-status')).toBe(item.expected)
      expect(fixture.container.querySelector('[data-slot="trace-icon"] svg')?.classList.contains('motion-safe:animate-spin')).toBe(item.spinning)
      expect(fixture.container.querySelector('[data-slot="trace-title"]')?.textContent).toBe(item.label)
    }
  } finally {
    await fixture.dispose()
  }
})

test('execution activity maps current turn task display states and row execution facts', async () => {
  const fixture = mountBrowserTest({ getTaskTools: async () => [], getSubagents: async () => [] })
  const cases: Array<{
    phase: TaskViewRow['task']['phase']
    connected?: boolean
    agentStatus?: string
    rowExecution?: TurnExecution
    turnExecution?: TurnExecution
    expected: TraceStatusKind
    expectedTurnStatus?: TurnExecution['status']
    expectedOutcome?: TurnOutcome
    label: string
    spinning: boolean
  }> = [
    { phase: 'running', expected: 'running', label: '执行中', spinning: true },
    { phase: 'completed', expected: 'success', label: '已完成', spinning: false },
    { phase: 'running', connected: false, expected: 'pending', label: '本机状态未确认（最后：执行中）', spinning: false },
    { phase: 'running', agentStatus: 'waiting_human', expected: 'pending', label: '等待执行电脑人工处理', spinning: false },
    { phase: 'running', agentStatus: 'waiting_children', expected: 'pending', label: '等待子任务', spinning: false },
    {
      phase: 'running',
      rowExecution: turnExecution({ status: 'stopping', stepCount: 2, requestCount: 3 }),
      expected: 'running',
      expectedTurnStatus: 'stopping',
      label: '正在收敛',
      spinning: true,
    },
    {
      phase: 'cancelled',
      rowExecution: turnExecution({ status: 'idle', outcome: 'aborted' }),
      expected: 'cancelled',
      expectedTurnStatus: 'idle',
      expectedOutcome: 'aborted',
      label: '本轮已取消',
      spinning: false,
    },
    {
      phase: 'cancelled',
      rowExecution: turnExecution({ status: 'idle', outcome: 'cancelled' }),
      expected: 'cancelled',
      expectedTurnStatus: 'idle',
      expectedOutcome: 'cancelled',
      label: '已停止',
      spinning: false,
    },
    {
      phase: 'completed',
      turnExecution: turnExecution({ status: 'idle', outcome: 'completed', stepCount: 4 }),
      expected: 'success',
      expectedTurnStatus: 'idle',
      expectedOutcome: 'completed',
      label: '已回复',
      spinning: false,
    },
  ]
  try {
    for (const item of cases) {
      await settleBrowserTest(() =>
        fixture.root.render(
          <ExecutionActivity
            scope={scope}
            row={taskRow(item.phase, {
              ...(item.agentStatus === undefined ? {} : { agent_status: item.agentStatus }),
              ...(item.rowExecution === undefined ? {} : { execution: item.rowExecution }),
            })}
            connected={item.connected ?? true}
            disabled={false}
            send={async () => true}
            turn={displayTurn({
              taskId: scope.taskId,
              phase: item.phase,
              ...(item.turnExecution === undefined ? {} : { execution: item.turnExecution }),
            })}
          />,
        ),
      )
      const activity = fixture.container.querySelector<HTMLElement>('.execution-activity')
      expect(fixture.container.querySelector('[data-slot="trace-line"]')?.getAttribute('data-status')).toBe(item.expected)
      expect(fixture.container.querySelector('[data-slot="trace-icon"]')?.getAttribute('data-status')).toBe(item.expected)
      expect(fixture.container.querySelector('[data-slot="trace-icon"] svg')?.classList.contains('motion-safe:animate-spin')).toBe(item.spinning)
      expect(fixture.container.querySelector('[data-slot="trace-title"]')?.textContent).toBe(item.label)
      expect(activity?.getAttribute('data-turn-status')).toBe(item.expectedTurnStatus ?? null)
      expect(activity?.getAttribute('data-turn-outcome')).toBe(item.expectedOutcome ?? null)
      const steps = item.rowExecution?.stepCount ?? item.turnExecution?.stepCount
      if (steps) {
        expect([...fixture.container.querySelectorAll('.execution-duration')].map((node) => node.textContent)).toContain(`${steps} 个步骤`)
      }
    }
  } finally {
    await fixture.dispose()
  }
})

test('execution activity centers its trace icon inside the trigger and toggles from the icon for current and historical turns', async () => {
  const fixture = mountBrowserTest({ getTaskTools: async () => [], getSubagents: async () => [] })
  try {
    for (const turn of [displayTurn({ taskId: scope.taskId, phase: 'running' }), displayTurn()]) {
      await settleBrowserTest(() => fixture.root.render(<ExecutionActivity key={turn.taskId} scope={scope} row={taskRow('running')} connected disabled={false} send={async () => true} turn={turn} />))
      const trigger = fixture.container.querySelector<HTMLElement>('.execution-trigger')!
      const icon = fixture.container.querySelector<HTMLElement>('[data-slot="trace-icon"]')!
      const title = fixture.container.querySelector<HTMLElement>('[data-slot="trace-title"]')!
      const content = fixture.container.querySelector<HTMLElement>('[data-slot="collapsible-content"]')!
      expect(trigger.contains(icon)).toBe(true)
      expect(icon.getAttribute('aria-hidden')).toBe('true')
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(content.hasAttribute('hidden')).toBe(true)
      const centerY = (rect: DOMRect): number => rect.top + rect.height / 2
      const triggerCenter = centerY(trigger.getBoundingClientRect())
      const iconCenter = centerY(icon.getBoundingClientRect())
      const titleCenter = centerY(title.getBoundingClientRect())
      expect(Math.abs(iconCenter - triggerCenter)).toBeLessThanOrEqual(2)
      expect(Math.abs(iconCenter - titleCenter)).toBeLessThanOrEqual(2)

      await act(async () => {
        await userEvent.click(icon)
      })
      await settleBrowserTest()
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      expect(content.hasAttribute('hidden')).toBe(false)

      await act(async () => {
        await userEvent.click(icon)
      })
      await settleBrowserTest()
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(content.hasAttribute('hidden')).toBe(true)
    }
  } finally {
    await fixture.dispose()
  }
})

test('todo list maps statuses to trace rows, preserves counts and toggles disclosure', async () => {
  const fixture = mountBrowserTest()
  const todos: TodoItem[] = [
    { content: '补充回归测试', status: 'pending' },
    { content: '实现执行状态映射', status: 'in_progress' },
    { content: '确认计划评审', status: 'completed' },
  ]
  try {
    await settleBrowserTest(() => fixture.root.render(<TodoList todos={todos} label="测试清单" />))
    const trigger = page.getByRole('button', { name: '折叠或展开测试清单', exact: true })
    expect(trigger.element().getAttribute('aria-expanded')).toBe('true')
    expect(fixture.container.querySelector('[role="status"]')?.textContent).toBe('1 待办 · 1 进行中 · 1 已完成')
    expect(fixture.container.querySelector('[aria-label="测试清单条目"]')).not.toBeNull()
    const rows = [...fixture.container.querySelectorAll<HTMLElement>('[data-todo-status]')]
    expect(
      rows.map((row): [string | null, string | null, boolean] => [
        row.getAttribute('data-todo-status'),
        row.getAttribute('data-status'),
        row.querySelector('[data-slot="trace-icon"] svg')?.classList.contains('motion-safe:animate-spin') === true,
      ]),
    ).toEqual([
      ['pending', 'pending', false],
      ['in_progress', 'running', true],
      ['completed', 'success', false],
    ])
    expect(rows.map((row) => row.querySelector('[data-slot="trace-status"]')?.textContent)).toEqual(['待办', '进行中', '已完成'])

    await clickButton('折叠或展开测试清单')
    expect(trigger.element().getAttribute('aria-expanded')).toBe('false')
    expect(fixture.container.querySelector('[data-slot="collapsible-content"]')?.hasAttribute('hidden')).toBe(true)
    await clickButton('折叠或展开测试清单')
    expect(trigger.element().getAttribute('aria-expanded')).toBe('true')
    expect(fixture.container.querySelector('[data-slot="collapsible-content"]')?.hasAttribute('hidden')).toBe(false)

    await settleBrowserTest(() => fixture.root.render(<TodoList todos={[]} label="空清单" />))
    expect(fixture.container.textContent).toContain('清单已清空')
    expect(fixture.container.querySelector('[data-slot="trace"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('model retry status shows waiting retry facts, controls stop and hides settled or inactive retries', async () => {
  const fixture = mountBrowserTest()
  const stops: number[] = []
  const execution = turnExecution({
    status: 'running',
    requestCount: 3,
    retries: [
      {
        retryId: 'retry-1',
        provider: 'openai',
        policy: { mode: 'normal' },
        policyKey: 'key',
        retry: 2,
        maxRetries: 5,
        delayMs: 1500,
        failure: { code: 'RATE_LIMIT', message: 'busy' },
        status: 'waiting',
      },
    ],
  })
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <ModelRetryStatus
          execution={execution}
          disabled={false}
          stop={() => {
            stops.push(1)
          }}
        />,
      ),
    )
    const status = fixture.container.querySelector('[role="status"][aria-label="模型请求重试状态"]')
    expect(status?.textContent).toContain('openai · 等待 1.5 秒后重试 · 第 2 / 5 次 · RATE_LIMIT')
    expect(status?.textContent).toContain('已发送 3 次模型请求')
    expect(fixture.container.querySelector('[data-slot="trace-line"]')?.getAttribute('data-status')).toBe('running')
    const stop = page.getByRole('button', { name: '停止重试', exact: true }).element() as HTMLButtonElement
    expect(stop.disabled).toBe(false)
    await act(async () => {
      await userEvent.click(stop)
    })
    expect(stops).toHaveLength(1)

    await settleBrowserTest(() =>
      fixture.root.render(
        <ModelRetryStatus
          execution={execution}
          disabled
          stop={() => {
            stops.push(1)
          }}
        />,
      ),
    )
    expect((page.getByRole('button', { name: '停止重试', exact: true }).element() as HTMLButtonElement).disabled).toBe(true)

    await settleBrowserTest(() =>
      fixture.root.render(
        <ModelRetryStatus
          execution={{
            ...execution,
            retries: (execution.retries ?? []).map((retry) => ({ ...retry, status: 'settled' as const })),
          }}
          disabled={false}
        />,
      ),
    )
    expect(fixture.container.querySelector('[aria-label="模型请求重试状态"]')).toBeNull()
    await settleBrowserTest(() => fixture.root.render(<ModelRetryStatus execution={{ ...execution, outcome: 'completed' }} disabled={false} />))
    expect(fixture.container.querySelector('[aria-label="模型请求重试状态"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('approval history distinguishes rejected, cancelled and unavailable decisions in trace statuses', async () => {
  const fixture = mountBrowserTest()
  const decided = (outcome: 'rejected' | 'cancelled' | 'unavailable'): OperationApproval => {
    const base = approval()
    return { ...base, id: `approval-${outcome}`, decision: { outcome, decidedAt: 2 }, request: { ...base.request, operation: `操作-${outcome}` } }
  }
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <OperationApprovalPanel
          scope={scope}
          projectId="project"
          conversationId="session"
          approvals={(['rejected', 'cancelled', 'unavailable'] as const).map(decided)}
          policies={[]}
          disabled={false}
        />,
      ),
    )
    await clickButton('审批历史（最近 3 项）')
    const expected = [
      ['rejected', 'error', '已拒绝'],
      ['cancelled', 'cancelled', '已取消'],
      ['unavailable', 'error', '审批通道不可用'],
    ] as const
    for (const [outcome, status, text] of expected) {
      const card = fixture.container.querySelector(`.operation-approval-card[aria-label="操作审批：操作-${outcome}"]`)
      expect(card?.querySelector('[data-slot="trace-line"]')?.getAttribute('data-status')).toBe(status)
      expect(card?.querySelector('[data-slot="trace-status"]')?.textContent).toBe(text)
    }
  } finally {
    await fixture.dispose()
  }
})

test('operation approvals reuse Trace status and collapsibles while keeping policy controls and decision details interactive', async () => {
  const policyCalls: unknown[] = []
  const fixture = mountBrowserTest({
    setApprovalPolicy: async (input) => {
      policyCalls.push(input)
      return policy({ id: 'policy-2', policy: input.policy })
    },
    getWorkbenchSnapshot: async () => ({
      scopeId: scope.scopeId,
      generation: scope.generation,
      revision: 2,
      connected: true,
      sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [] },
      projects: [],
      projectAccess: { [scope.projectId]: 'a'.repeat(64) },
      control: null,
      localTasks: [],
    }),
    getConversationHistory: async () => ({ messages: [], truncated: false, unavailable: false }),
  })
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <OperationApprovalPanel
          scope={scope}
          projectId="project"
          conversationId="session"
          approvals={[approval(), approval({ id: 'approval-2', decision: { outcome: 'allowed-once', decidedAt: 2 } })]}
          policies={[policy()]}
          disabled={false}
        />,
      ),
    )
    const cards = [...fixture.container.querySelectorAll<HTMLElement>('.operation-approval-card')]
    expect(cards).toHaveLength(1)
    expect(cards[0]?.querySelector('[data-slot="trace-line"]')?.getAttribute('data-status')).toBe('pending')
    expect(cards[0]?.querySelector('[data-slot="trace-status"][role="status"]')?.textContent).toBe('等待主进程安全确认窗口中的真人确认')
    expect(cards[0]?.querySelector('[data-slot="trace-title"]')?.textContent).toBe('运行命令')
    expect(getComputedStyle(cards[0]!.querySelector<HTMLElement>('[data-slot="trace-line"] > div')!).rowGap).toBe('12px')
    expect(getComputedStyle(cards[0]!.querySelector<HTMLElement>('[data-slot="code-block-content"]')!).borderTopWidth).toBe('0px')
    const commandTrigger = page.getByRole('button', { name: '准确命令与沙箱策略', exact: true })
    expect(commandTrigger.element().getAttribute('aria-expanded')).toBe('true')
    const commandContent = fixture.container.querySelector<HTMLElement>('[data-slot="trace-collapsible-content"]')!
    expect(commandContent.textContent).toContain('"executable": "bash"')
    expect(getComputedStyle(commandContent).marginTop).toBe('12px')
    expect(commandContent.querySelector('[data-slot="code-block-content"]')?.getAttribute('aria-label')).toBe('命令与沙箱策略 JSON')
    await clickButton('准确命令与沙箱策略')
    expect(commandTrigger.element().getAttribute('aria-expanded')).toBe('false')

    const paramsTrigger = page.getByRole('button', { name: '调用归属与参数', exact: true })
    expect(paramsTrigger.element().getAttribute('aria-expanded')).toBe('false')
    await clickButton('调用归属与参数')
    expect(paramsTrigger.element().getAttribute('aria-expanded')).toBe('true')
    await expect.element(page.getByText('任务 task v1 · 代理 actor · 尝试 1', { exact: true })).toBeVisible()
    const argumentsBlock = fixture.container.querySelector<HTMLElement>('[data-slot="code-block-content"][aria-label="调用参数 JSON"]')!
    expect(getComputedStyle(argumentsBlock.closest<HTMLElement>('[data-slot="trace-collapsible-content"]')!).marginTop).toBe('12px')

    const historyTrigger = page.getByRole('button', { name: '审批历史（最近 1 项）', exact: true })
    expect(historyTrigger.element().getAttribute('aria-expanded')).toBe('false')
    await clickButton('审批历史（最近 1 项）')
    expect(fixture.container.querySelectorAll('.operation-approval-card')).toHaveLength(2)
    const decided = fixture.container.querySelectorAll<HTMLElement>('.operation-approval-card')[1]!
    expect(decided.querySelector('[data-slot="trace-status"]')?.textContent).toBe('已允许一次')
    expect(decided.querySelector('[data-slot="trace-line"]')?.getAttribute('data-status')).toBe('success')

    const policySelect = page.getByRole('combobox', { name: '会话审批策略', exact: true })
    expect(policySelect.element().textContent).toContain('需要时询问')
    await act(async () => {
      await userEvent.click(policySelect.element() as HTMLElement)
    })
    await act(async () => {
      await userEvent.click(page.getByRole('option', { name: '不询问，拒绝审批请求', exact: true }).element() as HTMLElement)
    })
    await settleBrowserTest()
    await expect.poll(() => policyCalls.length).toBe(1)
    expect(policyCalls[0]).toMatchObject({ ...scope, projectId: 'project', conversationId: 'session', sessionId: 'session', expectedPolicyId: 'policy-1', policy: 'never' })
  } finally {
    await fixture.dispose()
  }
})

test('approval policy panel edits session network allowlist with inherit and custom lists', async () => {
  const policyCalls: unknown[] = []
  const fixture = mountBrowserTest({
    setApprovalPolicy: async (input) => {
      policyCalls.push(input)
      return policy({
        id: `policy-${policyCalls.length + 1}`,
        at: policyCalls.length + 1,
        policy: input.policy,
        ...(input.networkAllowlist !== undefined ? { networkAllowlist: input.networkAllowlist } : {}),
      })
    },
    getWorkbenchSnapshot: async () => ({
      scopeId: scope.scopeId,
      generation: scope.generation,
      revision: 2,
      connected: true,
      sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [] },
      projects: [],
      projectAccess: { [scope.projectId]: 'a'.repeat(64) },
      control: null,
      localTasks: [],
    }),
    getConversationHistory: async () => ({ messages: [], truncated: false, unavailable: false }),
  })
  try {
    toast.dismiss()
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <OperationApprovalPanel scope={scope} projectId="project" conversationId="session" approvals={[]} policies={[policy()]} disabled={false} />
          <AppToaster />
        </>,
      ),
    )
    expect(page.getByRole('combobox', { name: '网络白名单', exact: true }).element().textContent).toContain('继承项目白名单')
    expect(document.querySelector('#session-network-allowlist')).toBeNull()
    await act(async () => {
      await userEvent.click(page.getByRole('combobox', { name: '网络白名单', exact: true }).element() as HTMLElement)
    })
    await act(async () => {
      await userEvent.click(page.getByRole('option', { name: '自定义白名单', exact: true }).element() as HTMLElement)
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.querySelector('.operation-approvals')?.hasAttribute('aria-hidden')).toBe(false)
    const textarea = (): HTMLTextAreaElement => fixture.container.querySelector<HTMLTextAreaElement>('#session-network-allowlist')!
    expect(textarea()).not.toBeNull()
    expect(page.getByLabelText('自定义网络白名单', { exact: true }).element()).toBe(textarea())
    expect(textarea().getAttribute('aria-describedby')).toBe('session-network-allowlist-hint')
    expect(textarea().getAttribute('aria-invalid')).toBeNull()
    await act(async () => {
      await userEvent.fill(textarea(), 'https://bad.example.com')
    })
    await clickButton('保存网络白名单')
    expect(policyCalls).toEqual([])
    expect(fixture.container.querySelector('.operation-approvals [role="alert"]')?.textContent).toContain('网络白名单格式无效')
    expect(fixture.container.querySelector('#session-network-allowlist-error')?.getAttribute('role')).toBe('alert')
    expect(textarea().getAttribute('aria-invalid')).toBe('true')
    expect(textarea().getAttribute('aria-describedby')).toBe('session-network-allowlist-hint session-network-allowlist-error')
    expect(fixture.container.textContent).not.toContain('Invalid network allowlist')

    await act(async () => {
      await userEvent.fill(textarea(), ' API.example.com\n127.0.0.1:8080 ')
    })
    await clickButton('保存网络白名单')
    await expect.poll(() => policyCalls.length).toBe(1)
    expect(policyCalls[0]).toMatchObject({
      ...scope,
      projectId: 'project',
      conversationId: 'session',
      sessionId: 'session',
      expectedPolicyId: 'policy-1',
      policy: 'ask',
      networkAllowlist: ['api.example.com', '127.0.0.1:8080'],
    })
    expect(fixture.container.querySelector('.operation-approvals [role="alert"]')).toBeNull()

    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <OperationApprovalPanel
            scope={scope}
            projectId="project"
            conversationId="session"
            approvals={[]}
            policies={[policy({ id: 'policy-2', at: 2, networkAllowlist: ['cdn.example.com'] })]}
            disabled={false}
          />
          <AppToaster />
        </>,
      ),
    )
    await expect.poll(() => fixture.container.querySelector<HTMLTextAreaElement>('#session-network-allowlist')?.value).toBe('cdn.example.com')
    expect(page.getByRole('combobox', { name: '网络白名单', exact: true }).element().textContent).toContain('自定义白名单')
    expect(textarea().value).toBe('cdn.example.com')
    expect(textarea().getAttribute('aria-describedby')).toBe('session-network-allowlist-hint')
    expect(textarea().getAttribute('aria-invalid')).toBeNull()
    await act(async () => {
      await userEvent.click(page.getByRole('combobox', { name: '网络白名单', exact: true }).element() as HTMLElement)
    })
    await act(async () => {
      await userEvent.click(page.getByRole('option', { name: '继承项目白名单', exact: true }).element() as HTMLElement)
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.querySelector('.operation-approvals')?.hasAttribute('aria-hidden')).toBe(false)
    await clickButton('保存网络白名单')
    await expect.poll(() => policyCalls.length).toBe(2)
    expect(policyCalls[1]).toMatchObject({ ...scope, expectedPolicyId: 'policy-2', policy: 'ask', clearNetworkAllowlist: true })
    expect(policyCalls[1]).not.toHaveProperty('networkAllowlist')
    await expect.poll(() => fixture.container.querySelector('#session-network-allowlist')).toBeNull()
    expect(page.getByRole('combobox', { name: '网络白名单', exact: true }).element().textContent).toContain('继承项目白名单')

    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <OperationApprovalPanel
            scope={scope}
            projectId="project"
            conversationId="session"
            approvals={[]}
            policies={[policy({ id: 'policy-4', at: 4, networkAllowlist: ['external.example.com'] })]}
            disabled={false}
          />
          <AppToaster />
        </>,
      ),
    )
    await expect.poll(() => fixture.container.querySelector<HTMLTextAreaElement>('#session-network-allowlist')?.value).toBe('external.example.com')
    expect(page.getByRole('combobox', { name: '网络白名单', exact: true }).element().textContent).toContain('自定义白名单')
    expect(fixture.container.querySelector('.operation-approvals [role="alert"]')).toBeNull()
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('approval policy changes disable the select while busy and recover after a failed request', async () => {
  const pending = Promise.withResolvers<ApprovalPolicyFact>()
  let calls = 0
  const fixture = mountBrowserTest({
    setApprovalPolicy: () => {
      calls += 1
      return pending.promise
    },
  })
  try {
    toast.dismiss()
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <OperationApprovalPanel scope={scope} projectId="project" conversationId="session" approvals={[]} policies={[policy()]} disabled={false} />
          <AppToaster />
        </>,
      ),
    )
    await act(async () => {
      await userEvent.click(page.getByRole('combobox', { name: '会话审批策略', exact: true }).element() as HTMLElement)
    })
    await act(async () => {
      await userEvent.click(page.getByRole('option', { name: '不询问，拒绝审批请求', exact: true }).element() as HTMLElement)
    })
    await settleBrowserTest()
    const select = (): HTMLButtonElement => fixture.container.querySelector<HTMLButtonElement>('#session-approval-policy')!
    expect(calls).toBe(1)
    expect(select().disabled).toBe(true)

    await act(async () => {
      pending.reject(new Error('policy update failed'))
      await Promise.resolve()
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('审批策略未更新：policy update failed')
    expect(fixture.container.querySelector('.operation-approvals [role="alert"]')).toBeNull()
    expect(select().disabled).toBe(false)
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('approval policy network save keeps the returned fact visible during a slow refresh and after parent props catch up', async () => {
  const policyCalls: unknown[] = []
  const snapshot = {
    scopeId: scope.scopeId,
    generation: scope.generation,
    revision: 2,
    connected: true,
    sessions: { revision: 1, sort: 'recent' as const, projectSorts: {}, entries: [] },
    projects: [] as [],
    projectAccess: { [scope.projectId]: 'a'.repeat(64) },
    control: null,
    localTasks: [] as [],
  }
  const refresh = Promise.withResolvers<typeof snapshot>()
  const fixture = mountBrowserTest({
    setApprovalPolicy: async (input) => {
      policyCalls.push(input)
      return policy({
        id: 'policy-2',
        at: 2,
        policy: input.policy,
        ...(input.networkAllowlist !== undefined ? { networkAllowlist: input.networkAllowlist } : {}),
      })
    },
    getWorkbenchSnapshot: async () => refresh.promise,
    getConversationHistory: async () => ({ messages: [], truncated: false, unavailable: false }),
  })
  try {
    toast.dismiss()
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <OperationApprovalPanel scope={scope} projectId="project" conversationId="session" approvals={[]} policies={[policy()]} disabled={false} />
          <AppToaster />
        </>,
      ),
    )
    await act(async () => {
      await userEvent.click(page.getByRole('combobox', { name: '网络白名单', exact: true }).element() as HTMLElement)
    })
    await act(async () => {
      await userEvent.click(page.getByRole('option', { name: '自定义白名单', exact: true }).element() as HTMLElement)
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.querySelector('.operation-approvals')?.hasAttribute('aria-hidden')).toBe(false)
    const textarea = (): HTMLTextAreaElement => fixture.container.querySelector<HTMLTextAreaElement>('#session-network-allowlist')!
    await act(async () => {
      await userEvent.fill(textarea(), 'saved.example.com')
    })
    await clickButton('保存网络白名单')
    await expect.poll(() => policyCalls.length).toBe(1)
    expect(textarea()).not.toBeNull()
    expect(textarea().value).toBe('saved.example.com')
    expect(page.getByRole('combobox', { name: '网络白名单', exact: true }).element().textContent).toContain('自定义白名单')
    expect(fixture.container.querySelector<HTMLButtonElement>('button[aria-busy="true"]')?.textContent).toContain('保存中…')
    expect(document.querySelector('[data-sonner-toast][data-type="error"]')).toBeNull()

    await settleBrowserTest(() => refresh.resolve(snapshot))
    await expect.poll(() => [...fixture.container.querySelectorAll<HTMLButtonElement>('button')].some((button) => button.textContent?.trim() === '保存网络白名单' && !button.disabled)).toBe(true)
    expect(textarea().value).toBe('saved.example.com')

    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <OperationApprovalPanel
            scope={scope}
            projectId="project"
            conversationId="session"
            approvals={[]}
            policies={[policy({ id: 'policy-2', at: 2, networkAllowlist: ['saved.example.com'] })]}
            disabled={false}
          />
          <AppToaster />
        </>,
      ),
    )
    await expect.poll(() => textarea().value).toBe('saved.example.com')
    expect(fixture.container.querySelector('.operation-approvals [role="alert"]')).toBeNull()
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('approval policy network save reports refresh failure, keeps the returned fact and allows retry', async () => {
  const policyCalls: unknown[] = []
  const fixture = mountBrowserTest({
    setApprovalPolicy: async (input) => {
      policyCalls.push(input)
      return policy({
        id: `policy-${policyCalls.length + 1}`,
        at: policyCalls.length + 1,
        policy: input.policy,
        ...(input.networkAllowlist !== undefined ? { networkAllowlist: input.networkAllowlist } : {}),
      })
    },
    getWorkbenchSnapshot: async () => {
      throw new Error('snapshot unavailable')
    },
    getConversationHistory: async () => ({ messages: [], truncated: false, unavailable: false }),
  })
  try {
    toast.dismiss()
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <OperationApprovalPanel scope={scope} projectId="project" conversationId="session" approvals={[]} policies={[policy()]} disabled={false} />
          <AppToaster />
        </>,
      ),
    )
    await act(async () => {
      await userEvent.click(page.getByRole('combobox', { name: '网络白名单', exact: true }).element() as HTMLElement)
    })
    await act(async () => {
      await userEvent.click(page.getByRole('option', { name: '自定义白名单', exact: true }).element() as HTMLElement)
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.querySelector('.operation-approvals')?.hasAttribute('aria-hidden')).toBe(false)
    const textarea = (): HTMLTextAreaElement => fixture.container.querySelector<HTMLTextAreaElement>('#session-network-allowlist')!
    await act(async () => {
      await userEvent.fill(textarea(), 'keep.example.com')
    })
    await clickButton('保存网络白名单')
    await expect.poll(() => policyCalls.length).toBe(1)
    await expect.poll(() => document.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('工作区刷新失败')
    expect(document.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('本机连接异常')
    expect(textarea()).not.toBeNull()
    expect(textarea().value).toBe('keep.example.com')
    expect(page.getByRole('combobox', { name: '网络白名单', exact: true }).element().textContent).toContain('自定义白名单')
    const saveButton = (): HTMLButtonElement | undefined => [...fixture.container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === '保存网络白名单')
    expect(saveButton()?.disabled).toBe(false)

    await clickButton('保存网络白名单')
    await expect.poll(() => policyCalls.length).toBe(2)
    expect(policyCalls[1]).toMatchObject({
      ...scope,
      projectId: 'project',
      conversationId: 'session',
      sessionId: 'session',
      expectedPolicyId: 'policy-2',
      policy: 'ask',
      networkAllowlist: ['keep.example.com'],
    })
    expect(textarea().value).toBe('keep.example.com')
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})
