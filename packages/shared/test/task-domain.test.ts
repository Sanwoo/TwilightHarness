import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  type LifecycleEvent,
  type TaskCommand,
  type TaskViewState,
  type TodoWriteEvent,
  commandBoundaryRejection,
  emptyDependencies,
  isTaskCommandRetry,
  mergeDependencies,
  parsePlanCommand,
  planModeLabel,
  projectTodos,
  projectTurnExecution,
  questionAnswerRejection,
  questionAnswerSkipped,
  questionAnswerText,
  resolveCompactionPolicy,
  selectPlanMode,
  taskTerminal,
  todoResult,
  type UserQuestionItem,
} from '@workspace/shared/tasks'

test('taskTerminal identifies only terminal phases', (): void => {
  const cases: [TaskViewState['phase'], boolean][] = [
    ['ready', false],
    ['running', false],
    ['paused', false],
    ['waiting', false],
    ['completed', true],
    ['cancelled', true],
    ['requires_review', true],
  ]
  for (const [phase, expected] of cases) assert.equal(taskTerminal(phase), expected, phase)
})

test('isTaskCommandRetry preserves submit_turn identity across transport metadata without ignoring action changes', (): void => {
  const action = { kind: 'submit_turn' as const, text: 'hello', mode: 'queue' as const, project_version: 1, confirm: 'inherit_authority' as const }
  const saved: TaskCommand = {
    command_id: 'cmd',
    task_id: 'task',
    task_version: 1,
    expected_revision: 1,
    expected_state: 'paused',
    expires_at: 1000,
    delivery: 1,
    action,
  }
  assert.equal(isTaskCommandRetry(saved, { ...saved, delivery: 2, expires_at: 2000 }), true)
  assert.equal(isTaskCommandRetry(saved, { ...saved, action: { ...action, text: 'different' } }), false)
  assert.equal(isTaskCommandRetry(saved, { ...saved, task_id: 'other-task' }), false)
  const stop: TaskCommand = { ...saved, action: { kind: 'stop' } }
  assert.equal(isTaskCommandRetry(stop, { ...stop }), true)
  assert.equal(isTaskCommandRetry(stop, { ...stop, expires_at: 2000 }), false)
})

test('commandBoundaryRejection reports expiry, version drift, terminal state and state mismatch per action class', (): void => {
  const state: Pick<TaskViewState, 'task_version' | 'revision' | 'phase'> = { task_version: 1, revision: 2, phase: 'paused' }
  const command = (action: TaskCommand['action'], overrides: Partial<TaskCommand> = {}): TaskCommand => ({
    command_id: 'cmd',
    task_id: 'task',
    task_version: 1,
    expected_revision: 2,
    expected_state: 'paused',
    expires_at: 1000,
    action,
    ...overrides,
  })
  const continueAction: TaskCommand['action'] = { kind: 'continue', project_version: 1 }
  assert.equal(commandBoundaryRejection(state, command(continueAction), 1000), 'expired')
  assert.equal(commandBoundaryRejection(state, command(continueAction, { task_version: 2 }), 999), 'version_changed')
  assert.equal(commandBoundaryRejection(state, command(continueAction, { expected_revision: 3 }), 999), 'version_changed')
  assert.equal(commandBoundaryRejection(state, command(continueAction, { expected_state: 'running' }), 999), 'state_changed')
  assert.equal(commandBoundaryRejection(state, command(continueAction), 999), null)
  assert.equal(commandBoundaryRejection({ ...state, phase: 'completed' }, command(continueAction, { expected_state: 'completed' }), 999), 'terminal')
  const conversation: TaskCommand['action'] = { kind: 'submit_turn', text: 'x', mode: 'queue', project_version: 1, confirm: 'inherit_authority' }
  assert.equal(commandBoundaryRejection(state, command(conversation, { expected_revision: 3 }), 999), 'version_changed')
  assert.equal(commandBoundaryRejection(state, command(conversation, { expected_revision: 1 }), 999), null)
  assert.equal(commandBoundaryRejection({ ...state, phase: 'completed' }, command({ kind: 'stop' }, { expected_revision: 1, expected_state: 'ready' }), 999), null)
})

test('projectTurnExecution reduces turn, step, request and retry lifecycle events', (): void => {
  const event = (overrides: Partial<LifecycleEvent>): LifecycleEvent => ({
    namespace: 'harness.lifecycle',
    id: 'event',
    type: 'turn/start',
    sessionId: 'session',
    turnId: 'turn',
    ...overrides,
  })
  let execution = projectTurnExecution(undefined, event({ type: 'turn/start' }))
  assert.equal(execution.status, 'running')
  assert.equal(execution.stepCount, 0)
  execution = projectTurnExecution(execution, event({ type: 'step/start', stepId: 'step-1' }))
  assert.equal(execution.stepCount, 1)
  assert.equal(execution.stepId, 'step-1')
  assert.deepEqual(execution.retries, [])
  execution = projectTurnExecution(execution, event({ type: 'request/dispatched' }))
  execution = projectTurnExecution(execution, event({ type: 'request/dispatched' }))
  assert.equal(execution.requestCount, 2)
  const retry = {
    retryId: 'retry-1',
    provider: 'provider',
    policy: { mode: 'normal' as const },
    policyKey: 'provider:normal',
    retry: 1,
    maxRetries: 5,
    delayMs: 100,
    failure: { code: 'RATE_LIMIT' as const, message: 'slow down' },
  }
  execution = projectTurnExecution(execution, event({ type: 'llm/retry', retry }))
  assert.deepEqual(execution.retries, [{ ...retry, status: 'waiting' }])
  execution = projectTurnExecution(execution, event({ type: 'llm/retry-started', retry: { ...retry, retry: 2 } }))
  assert.deepEqual(execution.retries, [{ ...retry, retry: 2, status: 'started' }])
  execution = projectTurnExecution(execution, event({ type: 'message/committed', role: 'assistant', messageId: 'message' }))
  assert.deepEqual(
    execution.retries?.map((entry) => entry.status),
    ['settled'],
  )
  execution = projectTurnExecution(execution, event({ type: 'step/end', outcome: 'error' }))
  assert.equal(execution.stepOutcome, 'error')
  execution = projectTurnExecution(execution, event({ type: 'turn/end', outcome: 'completed' }))
  assert.equal(execution.status, 'idle')
  assert.equal(execution.outcome, 'completed')
})

test('projectTurnExecution isolates a new turn and resets step-local state', (): void => {
  const event = (overrides: Partial<LifecycleEvent>): LifecycleEvent => ({
    namespace: 'harness.lifecycle',
    id: 'event',
    type: 'turn/start',
    sessionId: 'session',
    turnId: 'turn-one',
    ...overrides,
  })
  let execution = projectTurnExecution(undefined, event({ type: 'turn/start' }))
  execution = projectTurnExecution(execution, event({ type: 'step/start', stepId: 'step-1' }))
  execution = projectTurnExecution(
    execution,
    event({
      type: 'llm/retry',
      retry: {
        retryId: 'retry-1',
        provider: 'provider',
        policy: { mode: 'normal' },
        policyKey: 'provider:normal',
        retry: 1,
        maxRetries: 5,
        delayMs: 100,
        failure: { code: 'SERVER', message: 'failed' },
      },
    }),
  )
  const next = projectTurnExecution(execution, event({ type: 'step/start', sessionId: 'session-two', turnId: 'turn-two', stepId: 'step-2' }))
  assert.equal(next.sessionId, 'session-two')
  assert.equal(next.turnId, 'turn-two')
  assert.equal(next.stepCount, 1)
  assert.equal(next.stepId, 'step-2')
  assert.deepEqual(next.retries, [])
  assert.equal(next.requestCount, undefined)
})

test('todoResult counts statuses and projectTodos resets only on a new turn', (): void => {
  const todos = [
    { content: 'a', status: 'pending' as const },
    { content: 'b', status: 'in_progress' as const },
    { content: 'c', status: 'completed' as const },
    { content: 'd', status: 'pending' as const },
  ]
  assert.deepEqual(todoResult(todos).counts, { pending: 2, inProgress: 1, completed: 1 })
  const write: TodoWriteEvent = { namespace: 'harness.todo', type: 'todo/write', id: 'e', sessionId: 's', turnId: 't', callId: 'c', todos }
  assert.equal(projectTodos(null, write), todos)
  const keep: LifecycleEvent = { namespace: 'harness.lifecycle', type: 'message/committed', id: 'e', sessionId: 's', turnId: 't', messageId: 'm', role: 'assistant' }
  assert.equal(projectTodos(todos, keep), todos)
  const start: LifecycleEvent = { namespace: 'harness.lifecycle', type: 'turn/start', id: 'e', sessionId: 's', turnId: 't2' }
  assert.equal(projectTodos(todos, start), null)
})

test('mergeDependencies deduplicates identical pins, propagates completeness and rejects conflicts', (): void => {
  const empty = emptyDependencies()
  assert.deepEqual(empty, { complete: true, files: [], skills: [], tools: [] })
  const file = { fileId: 'file-1', version: 1, hash: 'a'.repeat(64) }
  const skill = { name: 'skill-a', version: '1.0.0', hash: 'b'.repeat(64) }
  const tool = { name: 'read_file', version: '1.0.0', hash: 'c'.repeat(64) }
  const merged = mergeDependencies(
    { complete: true, files: [file], skills: [skill], tools: [tool] },
    { complete: false, files: [file, { fileId: 'file-2', version: 2, hash: 'd'.repeat(64) }], skills: [skill], tools: [tool] },
  )
  assert.equal(merged.complete, false)
  assert.deepEqual(merged.files, [file, { fileId: 'file-2', version: 2, hash: 'd'.repeat(64) }])
  assert.deepEqual(merged.skills, [skill])
  assert.deepEqual(merged.tools, [tool])
  assert.throws(() => mergeDependencies({ ...empty, files: [file] }, { ...empty, files: [{ ...file, version: 2 }] }), /Conflicting dependency version/)
})

test('question answer helpers validate identities, options and produce readable summaries', (): void => {
  const questions: UserQuestionItem[] = [
    { id: 'q1', question: 'Pick one', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false },
    { id: 'q2', question: 'Pick many', options: [{ label: 'A' }, { label: 'B' }], multiSelect: true },
  ]
  assert.equal(questionAnswerSkipped({ id: 'q1', selected: [], custom: '   ' }), true)
  assert.equal(questionAnswerSkipped({ id: 'q1', selected: ['A'] }), false)
  assert.equal(
    questionAnswerRejection(questions, {
      answers: [
        { id: 'q1', selected: ['A'] },
        { id: 'q2', selected: ['A', 'B'], custom: 'more' },
      ],
    }),
    null,
  )
  assert.equal(
    questionAnswerRejection(questions, {
      answers: [
        { id: 'q1', selected: ['A', 'B'] },
        { id: 'q2', selected: [] },
      ],
    }),
    'bad_answer',
  )
  assert.equal(
    questionAnswerRejection(questions, {
      answers: [
        { id: 'q1', selected: ['Z'] },
        { id: 'q2', selected: [] },
      ],
    }),
    'bad_answer',
  )
  assert.equal(questionAnswerRejection(questions, { answers: [{ id: 'q1', selected: [] }] }), 'bad_answer')
  assert.equal(
    questionAnswerText({
      answers: [
        { id: 'q1', selected: ['A'], custom: 'note' },
        { id: 'q2', selected: [] },
      ],
    }),
    'q1：A；note\nq2：已跳过',
  )
})

test('plan mode helpers parse leading commands, toggle pending state and label projections', (): void => {
  assert.deepEqual(parsePlanCommand('/plan show me'), { active: true, message: 'show me' })
  assert.deepEqual(parsePlanCommand('/plan'), { active: true, message: '' })
  assert.deepEqual(parsePlanCommand('/plan off'), { active: false, message: '' })
  assert.equal(parsePlanCommand('/compaction'), undefined)
  assert.deepEqual(parsePlanCommand([{ kind: 'text', text: '/plan do work' }]), { active: true, message: 'do work' })
  let state = selectPlanMode(undefined, false, false)
  assert.deepEqual(state, { active: false, pending: false, entered: false })
  state = selectPlanMode(state, true, false)
  assert.deepEqual(state, { active: true, pending: false, entered: true })
  state = selectPlanMode(state, false, true)
  assert.deepEqual(state, { active: true, pending: true, entered: true })
  state = selectPlanMode(state, true, true)
  assert.deepEqual(state, { active: true, pending: false, entered: true })
  assert.equal(planModeLabel(undefined), '执行模式')
  assert.equal(planModeLabel({ active: true, pending: false }), '规划模式')
  assert.equal(planModeLabel({ active: false, pending: true }), '执行中 · 下步进入规划')
  assert.equal(planModeLabel({ active: true, pending: true }), '规划中 · 下步退出')
})

test('resolveCompactionPolicy derives budgets from defaults, honors overrides and rejects invalid windows', (): void => {
  assert.deepEqual(resolveCompactionPolicy({ provider: 'p', id: 'm', contextWindow: 200000, maxTokens: 8192 }), {
    thresholdTokens: 126272,
    retainTokens: 30689,
    maxTokens: 65536,
    compactionRetries: 1,
    maxOverflowRetries: 1,
  })
  assert.deepEqual(
    resolveCompactionPolicy({
      provider: 'p',
      id: 'm',
      contextWindow: 100000,
      maxTokens: 4000,
      compaction: { thresholdRatio: 0.5, retainTokens: 1000, maxTokens: 4096, compactionRetries: 0, maxOverflowRetries: 2 },
    }),
    { thresholdTokens: 30464, retainTokens: 1000, maxTokens: 4096, compactionRetries: 0, maxOverflowRetries: 2 },
  )
  assert.throws(() => resolveCompactionPolicy({ provider: 'p', id: 'm', contextWindow: 1000, maxTokens: 100 }), /压缩预算无效/)
})
