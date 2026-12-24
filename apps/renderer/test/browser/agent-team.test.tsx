import { act } from 'react'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { TeamView } from '@workspace/shared/tasks'
import { AgentTeam } from '../../src/workbench/execution/agent-team.tsx'
import { clickButton, mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'improvements', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }

const fill = async (name: string, value: string): Promise<void> => {
  await act(async () => {
    await page.getByLabelText(name, { exact: true }).fill(value)
  })
}

test('team creation, task and message forms retain rejected submissions and clear acknowledged drafts', async () => {
  const team: TeamView = {
    id: scope.conversationId,
    revision: 1,
    mutable: true,
    reason: null,
    tasks: [],
    members: [{ id: 'member', name: 'helper', role: 'teammate', phase: 'active', status: 'inactive', resident: true, reason: null, description: '', taskId: 'child', taskVersion: 1, attempt: 1 }],
  }
  let accepted = false
  const fixture = mountBrowserTest({
    getTeam: async () => team,
    onTeamChanged: () => () => {},
    actOnTeam: async () => {
      if (!accepted) throw new Error('写入失败')
      return { teamId: team.id, revision: 2, message: '已保存' }
    },
  })
  const render = (): void => fixture.root.render(<AgentTeam {...scope} />)
  const expand = (): void =>
    fixture.container.querySelectorAll<HTMLElement>('[data-slot="collapsible-trigger"][data-state="closed"]').forEach((trigger) => {
      trigger.click()
    })
  try {
    await settleBrowserTest(render)
    await settleBrowserTest(expand)
    for (const [label, value] of [
      ['队友名称', 'reviewer'],
      ['职责', 'Review'],
      ['初始任务', 'Read files'],
      ['任务标题', 'Review task'],
      ['任务说明', 'Review changes'],
      ['给 helper 的消息', 'Keep this message'],
    ])
      await fill(label!, value!)
    for (const name of ['创建队友', '创建任务', '发送消息']) await clickButton(name)
    expect(fixture.container.querySelector<HTMLInputElement>('#teammate-name')!.value).toBe('reviewer')
    expect(fixture.container.querySelector<HTMLInputElement>('#team-task-subject')!.value).toBe('Review task')
    await settleBrowserTest(() => fixture.root.render(null))
    await settleBrowserTest(render)
    await settleBrowserTest(expand)
    expect(fixture.container.querySelector<HTMLTextAreaElement>('#team-message-member')!.value).toBe('Keep this message')
    accepted = true
    for (const name of ['创建队友', '创建任务', '发送消息']) await clickButton(name)
    for (const id of ['teammate-name', 'team-task-subject', 'team-message-member']) expect(fixture.container.querySelector<HTMLInputElement>(`#${id}`)!.value).toBe('')
  } finally {
    await fixture.dispose()
  }
})
