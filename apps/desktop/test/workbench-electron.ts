import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, expect, type ElectronApplication } from '@playwright/test'
import type { DesktopBridge, TaskView } from '@workspace/contracts'
import { desktopExecutable, desktopEnvironment, closeDesktop } from './electron-helpers.ts'
import { runRendererObservationChecks } from './renderer-observation.ts'

declare global {
  interface Window {
    harness: DesktopBridge
  }
}

/** Exercise local profiles and one conversation through the production main, preload, Renderer and Pi Runtime. */
export const runWorkbenchChecks = async (): Promise<void> => {
  const profile = await mkdtemp(join(tmpdir(), 'TwilightHarness-workbench-'))
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  let app: ElectronApplication | undefined
  try {
    app = await _electron.launch({
      executablePath: desktopExecutable(),
      args: [join(root, 'apps/desktop'), '--desktop-smoke', '--profile=A', `--test-user-data=${profile}`],
      env: desktopEnvironment(),
    })
    const page = await app.firstWindow()
    await page.context().setOffline(true)
    page.setDefaultTimeout(20000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForFunction((): boolean => !!window.harness)
    await runRendererObservationChecks(page)
    const view = (): Promise<TaskView> =>
      page.evaluate(async (): Promise<TaskView> => {
        const { scopeId, generation } = await window.harness.getLocalSnapshot()
        return window.harness.getTaskView({ scopeId, generation })
      })
    await page.getByRole('button', { name: '稍后设置', exact: true }).click()
    await expect(page.getByTestId('profile-name')).toHaveText('A')
    await page.getByRole('button', { name: '创建项目', exact: true }).first().click()
    await page.getByRole('dialog').getByLabel('项目名称').fill('核心工作台验收')
    await page.getByRole('dialog').getByRole('button', { name: '创建项目', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '核心工作台验收', exact: true })).toBeVisible()

    const taskId = await page.evaluate(async (): Promise<string> => {
      const local = await window.harness.getLocalSnapshot()
      const project = local.projects[0]!
      await window.harness.setLocalPermissions({
        scopeId: local.scopeId,
        generation: local.generation,
        expectedRevision: local.revision,
        projectId: project.id,
        permissions: { ...project.permissions, fileAccess: true },
      })
      const task = await window.harness.createLocalTask({
        scopeId: local.scopeId,
        generation: local.generation,
        projectId: project.id,
        confirmLocalInputs: true,
        agent: { mode: 'fake', prompt: '请读取文本并回复', confirmModelSend: false },
      })
      const row = (await window.harness.getTaskView({ scopeId: local.scopeId, generation: local.generation })).tasks.find((row) => row.task.task_id === task.taskId)!
      await window.harness.sendTaskCommand({
        scopeId: local.scopeId,
        generation: local.generation,
        command: {
          command_id: crypto.randomUUID(),
          task_id: task.taskId,
          task_version: row.task.task_version,
          expected_revision: row.task.revision,
          expected_state: row.task.phase,
          expires_at: Date.now() + 60000,
          action: { kind: 'continue', project_version: row.current_project_version },
        },
      })
      return task.taskId
    })
    await expect.poll(async (): Promise<string | undefined> => (await view()).tasks.find((row) => row.task.task_id === taskId)?.task.phase, { timeout: 45000 }).toBe('waiting')
    await page.getByRole('link', { name: 'Twilight Harness 首页', exact: true }).click()
    await page.getByRole('button', { name: '刷新工作台', exact: true }).click()
    const conversationId = (await view()).tasks.find((row) => row.task.task_id === taskId)!.task.conversation!.id
    await page
      .locator(`[data-session-id="${conversationId}"]`)
      .getByRole('button', { name: /^任务 / })
      .click()
    await page.getByLabel('回答', { exact: true }).fill('简洁、可核验')
    await page.getByRole('button', { name: '提交回答', exact: true }).click()
    await expect.poll(async (): Promise<string | undefined> => (await view()).tasks.find((row) => row.task.task_id === taskId)?.task.phase, { timeout: 45000 }).toBe('completed')
    const followup = '第二轮：请再简洁说明结论'
    await page.getByRole('textbox', { name: '后续要求', exact: true }).fill(followup)
    await page.getByRole('button', { name: '发送后续要求', exact: true }).click()
    await expect
      .poll(
        async (): Promise<boolean> => (await view()).tasks.find((row) => row.task.task_id === taskId)!.task.conversation!.turns.some((turn) => turn.text === followup && turn.status === 'completed'),
        { timeout: 45000 },
      )
      .toBe(true)
    await expect(page.getByRole('region', { name: '对话记录' })).toContainText(followup)
    await page.getByRole('button', { name: '会话日程', exact: true }).click()
    await page.getByRole('button', { name: '新建日程', exact: true }).click()
    await page.getByLabel('日程名称', { exact: true }).fill('优化回归日程')
    await page.getByLabel('投递内容', { exact: true }).fill('稍后检查状态')
    await page.getByLabel('延时秒数', { exact: true }).fill('3600')
    await page.getByRole('button', { name: '保存日程', exact: true }).click()
    const schedule = page.locator('[data-schedule-id]').filter({ hasText: '优化回归日程' })
    await expect(schedule).toBeVisible()
    await schedule.getByRole('button', { name: '编辑日程', exact: true }).click()
    await page.getByLabel('日程名称', { exact: true }).fill('已编辑的日程')
    await page.getByLabel('定时规则', { exact: true }).click()
    await page.getByRole('option', { name: '固定间隔', exact: true }).click()
    await page.getByLabel('间隔秒数（至少 60）', { exact: true }).fill('7200')
    await page.getByRole('button', { name: '保存日程', exact: true }).click()
    await expect(page.locator('[data-schedule-id]').filter({ hasText: '已编辑的日程' })).toContainText('固定间隔')
    await app.evaluate(({ BrowserWindow }): void => BrowserWindow.getAllWindows()[0]!.hide())
    await expect.poll(() => page.evaluate(() => window.harness.getWindowVisible())).toBe(false)
    await app.evaluate(({ BrowserWindow }): void => BrowserWindow.getAllWindows()[0]!.show())
    await expect.poll(() => page.evaluate(() => window.harness.getWindowVisible())).toBe(true)
    await page.getByRole('button', { name: '刷新日程', exact: true }).click()
    await expect(page.locator('[data-schedule-id]').filter({ hasText: '已编辑的日程' })).toBeVisible()
    await page.keyboard.press('Escape')
    const original = await page.evaluate(() => window.harness.getLocalSnapshot())
    const originalEvents = await page.evaluate((scope) => window.harness.getLocalEvents({ ...scope, after: 0 }), { scopeId: original.scopeId, generation: original.generation })
    await closeDesktop(app)
    app = undefined
    app = await _electron.launch({
      executablePath: desktopExecutable(),
      args: [join(root, 'apps/desktop'), '--desktop-smoke', '--profile=B', `--test-user-data=${profile}`],
      env: desktopEnvironment(),
    })
    const other = await app.firstWindow()
    await other.context().setOffline(true)
    await other.getByRole('button', { name: '稍后设置', exact: true }).click()
    await expect(other.getByTestId('profile-name')).toHaveText('B')
    const isolated = await other.evaluate(async () => {
      const snapshot = await window.harness.getLocalSnapshot()
      return {
        snapshot,
        tasks: await window.harness.getTaskView({ scopeId: snapshot.scopeId, generation: snapshot.generation }),
        preferences: await window.harness.loadUiPreferences({ scopeId: snapshot.scopeId, generation: snapshot.generation }),
      }
    })
    expect(isolated.snapshot.projects).toEqual([])
    expect(isolated.snapshot.models.providers).toEqual([])
    expect(isolated.tasks.tasks).toEqual([])
    expect(isolated.preferences.preferences.resources ?? []).toEqual([])
    await expect(other.evaluate((scope) => window.harness.getLocalEvents({ ...scope, after: 0 }), { scopeId: original.scopeId, generation: original.generation })).rejects.toThrow()
    await other.evaluate(async () => {
      const { scopeId, generation, revision } = await window.harness.getLocalSnapshot()
      await window.harness.createLocalProject({ scopeId, generation, expectedRevision: revision, name: 'B 独立项目' })
    })
    await closeDesktop(app)
    app = undefined
    app = await _electron.launch({
      executablePath: desktopExecutable(),
      args: [join(root, 'apps/desktop'), '--desktop-smoke', '--profile=A', `--test-user-data=${profile}`],
      env: desktopEnvironment(),
    })
    const restored = await app.firstWindow()
    await restored.context().setOffline(true)
    await restored.getByRole('button', { name: '稍后设置', exact: true }).click()
    await expect(restored.getByRole('button', { name: '核心工作台验收', exact: true })).toBeVisible()
    await expect(restored.getByRole('button', { name: 'B 独立项目', exact: true })).toHaveCount(0)
    const recovered = await restored.evaluate(async () => {
      const { scopeId, generation } = await window.harness.getLocalSnapshot()
      return { tasks: await window.harness.getTaskView({ scopeId, generation }), events: await window.harness.getLocalEvents({ scopeId, generation, after: 0 }) }
    })
    expect(recovered.tasks.tasks.find((row) => row.task.task_id === taskId)?.task.conversation?.turns.some((turn) => turn.text === followup && turn.status === 'completed')).toBe(true)
    expect(recovered.events.events).toEqual(originalEvents.events)
    console.log('WORKBENCH_ELECTRON_OK B01 offline welcome, project, Pi input, continuation, A/B/A persistence and isolation, schedule create/edit, hide/restore')
  } finally {
    try {
      if (app) await closeDesktop(app)
    } finally {
      await rm(profile, { recursive: true, force: true })
    }
  }
}
