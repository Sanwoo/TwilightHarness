import { act } from 'react'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { GoalView } from '@workspace/shared/tasks'
import '../../src/styles/globals.css'
import { mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import { GoalControls } from '../../src/workbench/execution/goal-controls.tsx'

test('goal revision conflicts keep the editor and offer explicit rebase', async () => {
  const goal: GoalView = {
    id: 'goal',
    revision: 1,
    objective: 'Original goal',
    phase: 'active',
    activation: 'armed',
    maxGoalRounds: 256,
    roundsStarted: 1,
    createdAt: 1,
    updatedAt: 1,
    lastOperation: 'create',
  }
  const fixture = mountBrowserTest()
  const render = (value: GoalView): void =>
    fixture.root.render(<GoalControls scope={{ scopeId: 'audit', generation: 'one' }} sessionId="session" goal={value} disabled={false} message="" error={false} send={async () => false} />)
  try {
    await settleBrowserTest(() => render(goal))
    await act(async () => {
      await page.getByRole('button', { name: '目标 · 进行中 · 1/256', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('button', { name: '修改目标', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('textbox', { name: '目标内容', exact: true }).fill('Unsaved goal edit')
    })
    expect(document.querySelector<HTMLTextAreaElement>('#goal-objective')!.value).toBe('Unsaved goal edit')
    await settleBrowserTest(() => render({ ...goal, revision: 2, roundsStarted: 2, updatedAt: 2 }))
    expect(document.querySelector<HTMLTextAreaElement>('#goal-objective')!.value).toBe('Unsaved goal edit')
    await act(async () => {
      await page.getByRole('button', { name: '保留修改并采用最新版本', exact: true }).click()
    })
    expect(document.querySelector<HTMLTextAreaElement>('#goal-objective')!.value).toBe('Unsaved goal edit')
  } finally {
    await fixture.dispose()
  }
})
