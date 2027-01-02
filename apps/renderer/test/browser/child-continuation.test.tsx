import { emptyResourceLayout, type Resource, type SubagentDirectory } from '@workspace/shared/resources'
import { type DesktopBridge } from '@workspace/shared/shell'
import { type TaskInput, type TaskReceipt, type TaskView } from '@workspace/shared/tasks'
import { act } from 'react'
import { expect, test } from 'vitest'
import { toast } from 'sonner'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import { clearLocalView, useLocalView } from '../../src/app/local-state.ts'
import { SubagentConversation } from '../../src/workbench/conversation/subagent-conversation.tsx'
import { loadResourceSession, openResource, resourceViewKey, saveResourceView } from '../../src/workbench/resources/resource-state.ts'
import { useWorkbench } from '../../src/workbench/workbench-state.ts'
import { mountBrowserTest, settleBrowserTest, workbenchSnapshot, localSnapshot } from './fixture.tsx'

const scope = { scopeId: 'child-scope', generation: 'generation-a', projectId: 'project', conversationId: 'conversation', taskId: 'parent' }
const resource = { kind: 'subagent', taskId: 'parent', taskVersion: 1, id: 'child', attempt: 1 } satisfies Resource
const local = localSnapshot(scope)
const parent: TaskView = {
  tasks: [
    {
      task: { task_id: 'parent', project_id: 'project', owner_device_id: 'owner', task_version: 1, revision: 1, attempt: 1, phase: 'running', question_id: null, project_version: 1 },
      current_project_version: 1,
    },
  ],
  commands: [],
}
const children = (): SubagentDirectory => [
  {
    id: 'child',
    attempt: 1,
    role: 'agent',
    title: 'Child conversation',
    phase: 'running',
    dependencies: [],
    required: true,
    attempts: [1],
    elapsedMs: null,
    usage: null,
    usageKind: 'fake-placeholder',
    capability: { history: false, continuable: true, reason: '', parentAttempt: 1, revision: 1 },
  },
]
const receipt = (input: TaskInput<'sendTaskCommand'>): TaskReceipt => ({
  command: input.command,
  result: { command_id: input.command.command_id, status: 'applied', reason: null, applied_at: 100, revision: 2, phase: 'running' },
})

const mountChild = async (bridge: Partial<DesktopBridge> = {}): Promise<ReturnType<typeof mountBrowserTest>> => {
  clearLocalView()
  const fixture = mountBrowserTest({
    loadResourceLayout: async () => ({ layout: emptyResourceLayout(), repaired: false }),
    saveResourceLayout: async (input) => ({ layout: input.layout, repaired: false }),
    getSubagents: async () => children(),
    getTaskView: async (input) => ({ ...parent, tasks: parent.tasks.map((row) => ({ ...row, task: { ...row.task, task_id: input.taskId ?? scope.taskId } })) }),
    getWorkbenchSnapshot: async () => workbenchSnapshot(scope, 1),
    confirmTaskSubmission: async () => null,
    ...bridge,
  })
  await act(async (): Promise<void> => {
    useLocalView.setState({ snapshot: local })
    useWorkbench.setState({ snapshot: workbenchSnapshot(scope, 1) })
    await loadResourceSession(scope)
    openResource(scope, resource)
    saveResourceView(resourceViewKey(scope, resource), { text: 'Continue the original work' })
    toast.dismiss()
    fixture.root.render(
      <>
        <SubagentConversation scope={scope} resource={resource} />
        <AppToaster />
      </>,
    )
  })
  await settleBrowserTest()
  return fixture
}

test('an uncertain continuation survives remount and retries its original command without fresh parent or directory metadata', async (): Promise<void> => {
  const sent: TaskInput<'sendTaskCommand'>[] = []
  let available = true
  const fixture = await mountChild({
    getTaskView: async () => {
      return parent
    },
    getSubagents: async () => (available ? children() : []),
    sendTaskCommand: async (input) => {
      sent.push(structuredClone(input))
      if (sent.length === 1) throw new Error('Receipt lost')
      return receipt(input)
    },
  })
  try {
    await settleBrowserTest(() => [...fixture.container.querySelectorAll('button')].find((button) => button.textContent === '发送给子代理')!.click())
    expect(sent).toHaveLength(1)
    await expect.poll(() => fixture.container.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('提交未确认')
    expect(fixture.container.querySelector('.conversation-dock .conversation-note')).toBeNull()
    expect(fixture.container.querySelector('textarea')!.readOnly).toBe(true)
    await settleBrowserTest(() => fixture.root.render(null))
    available = false
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <SubagentConversation scope={scope} resource={resource} />
          <AppToaster />
        </>,
      ),
    )
    await settleBrowserTest(() => [...fixture.container.querySelectorAll('button')].find((button) => button.textContent === '重试同一续接命令')!.click())
    await settleBrowserTest()
    expect(sent).toHaveLength(2)
    expect(sent[1]).toEqual(sent[0])
    expect(fixture.container.querySelector('textarea')!.value).toBe('')
    await expect.poll(() => fixture.container.querySelector('[data-sonner-toast][data-type="success"]')?.textContent ?? '').toContain('续接已确认')
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})
