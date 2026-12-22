import { _electron, expect, type ElectronApplication, type Page } from '@playwright/test'
import type { DesktopBridge } from '@workspace/shared/shell'
import type { TaskView } from '@workspace/shared/tasks'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeDesktop, desktopEnvironment, desktopExecutable } from './electron-helpers.ts'

declare global {
  interface Window {
    harness: DesktopBridge
  }
}

const entryPaths = (root: string): { product: string; harness: string } => ({ product: join(root, 'apps/desktop'), harness: join(root, 'apps/desktop/.harness') })

const launchDesktop = (root: string, profile: string, options: { entry?: 'product' | 'harness'; profileId?: string } = {}): Promise<ElectronApplication> => {
  const entry = options.entry === 'harness' ? entryPaths(root).harness : entryPaths(root).product
  return _electron.launch({
    executablePath: desktopExecutable(),
    args: [entry, '--desktop-smoke', `--profile=${options.profileId ?? 'A'}`, `--test-user-data=${profile}`],
    env: desktopEnvironment(),
  })
}

const launchHarness = (root: string, profile: string, profileId = 'A'): Promise<ElectronApplication> => launchDesktop(root, profile, { entry: 'harness', profileId })

/** Wait for the mounted bridge, optional test harness marker and the stable product interactive marker. */
const waitForInteractive = async (page: Page, expected: { testHarness: boolean }): Promise<void> => {
  await page.waitForFunction((): boolean => !!window.harness)
  if (expected.testHarness) await page.waitForFunction((): boolean => window.harness.testHarness?.marker === 'twilight-desktop-test-harness')
  else await page.waitForFunction((): boolean => window.harness.testHarness === undefined)
  await expect(page.locator('[data-app-ready="true"]')).toBeVisible({ timeout: 20000 })
}

/** Exercise local profiles and one conversation through the separately assembled test harness, Renderer and Pi Runtime. */
const runB01 = async (): Promise<void> => {
  const profile = await mkdtemp(join(tmpdir(), 'TwilightHarness-workbench-'))
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  let app: ElectronApplication | undefined
  try {
    const projectFolder = join(profile, '核心工作台验收')
    await mkdir(projectFolder, { recursive: true })
    app = await launchHarness(root, profile)
    const page = await app.firstWindow()
    // Main-owned native dialogs are real OS windows; this smoke test answers them with its own temporary folder.
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as unknown as typeof dialog.showOpenDialog
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
    }, projectFolder)
    await page.context().setOffline(true)
    page.setDefaultTimeout(20000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await waitForInteractive(page, { testHarness: true })
    const view = (): Promise<TaskView> =>
      page.evaluate(async (): Promise<TaskView> => {
        const { scopeId, generation } = await window.harness.getLocalSnapshot()
        return window.harness.getTaskView({ scopeId, generation })
      })
    expect((await page.evaluate(() => window.harness.getProfile())).id).toBe('A')
    await page.getByRole('button', { name: '打开文件夹', exact: true }).click()
    await expect(page.getByRole('button', { name: '核心工作台验收', exact: true })).toBeVisible()

    const taskId = await page.evaluate(async (): Promise<string> => {
      const local = await window.harness.getLocalSnapshot()
      const project = local.projects[0]!
      const testHarness = window.harness.testHarness
      if (!testHarness) throw new Error('Test harness unavailable')
      await window.harness.setLocalPermissions({
        scopeId: local.scopeId,
        generation: local.generation,
        expectedRevision: local.revision,
        projectId: project.id,
        permissions: { ...project.permissions, fileAccess: true },
      })
      const task = await testHarness.createFakeTask({
        scopeId: local.scopeId,
        generation: local.generation,
        projectId: project.id,
        confirmLocalInputs: true,
        agent: { prompt: '请读取文本并回复' },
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
    await page.locator(`[data-session-id="${conversationId}"]`).locator('.session-nav-button').click()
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
    const original = await page.evaluate(() => window.harness.getLocalSnapshot())
    await page.evaluate(async () => {
      const { scopeId, generation } = await window.harness.getLocalSnapshot()
      const saved = await window.harness.loadUiPreferences({ scopeId, generation })
      await window.harness.saveUiPreferences({ scopeId, generation, expectedRevision: saved.revision, preferences: { ...saved.preferences, theme: 'dark' } })
    })
    await closeDesktop(app)
    app = undefined
    app = await launchHarness(root, profile, 'B')
    const other = await app.firstWindow()
    await other.context().setOffline(true)
    await waitForInteractive(other, { testHarness: true })
    expect((await other.evaluate(() => window.harness.getProfile())).id).toBe('B')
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
    expect(isolated.preferences.preferences.theme).toBe('system')
    await expect(other.evaluate((scope) => window.harness.checkLocalSequence({ ...scope, after: 0 }), { scopeId: original.scopeId, generation: original.generation })).rejects.toThrow()
    const isolatedFolder = join(profile, 'B 独立项目')
    await mkdir(isolatedFolder, { recursive: true })
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as unknown as typeof dialog.showOpenDialog
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
    }, isolatedFolder)
    await other.evaluate(async () => {
      const { scopeId, generation, revision } = await window.harness.getLocalSnapshot()
      await window.harness.openProjectFolder({ scopeId, generation, expectedRevision: revision })
    })
    await closeDesktop(app)
    app = undefined
    app = await launchHarness(root, profile, 'A')
    const restored = await app.firstWindow()
    await restored.waitForFunction((): boolean => !!window.harness)
    expect(await restored.evaluate(() => ({ theme: window.harness.initialTheme, applied: document.documentElement.dataset.theme, dark: document.documentElement.classList.contains('dark') }))).toEqual(
      { theme: 'dark', applied: 'dark', dark: true },
    )
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getBackgroundColor())).toBe('#1C1C1E')
    await restored.context().setOffline(true)
    await waitForInteractive(restored, { testHarness: true })
    await expect(restored.getByRole('button', { name: '核心工作台验收', exact: true })).toBeVisible()
    await expect(restored.getByRole('button', { name: 'B 独立项目', exact: true })).toHaveCount(0)
    const recovered = await restored.evaluate(async (originalSequence) => {
      const snapshot = await window.harness.getLocalSnapshot()
      return {
        snapshot,
        sequence: await window.harness.checkLocalSequence({ scopeId: snapshot.scopeId, generation: snapshot.generation, after: originalSequence }),
        tasks: await window.harness.getTaskView({ scopeId: snapshot.scopeId, generation: snapshot.generation }),
      }
    }, original.sequence)
    expect(recovered.tasks.tasks.find((row) => row.task.task_id === taskId)?.task.conversation?.turns.some((turn) => turn.text === followup && turn.status === 'completed')).toBe(true)
    expect(recovered.snapshot.sequence).toBe(original.sequence)
    expect(recovered.sequence).toMatchObject({ version: 1, sequence: original.sequence, resyncRequired: false })
    const fakeFork = await restored.evaluate(async (targetTaskId) => {
      const local = await window.harness.getLocalSnapshot()
      const view = await window.harness.getTaskView({ scopeId: local.scopeId, generation: local.generation })
      const row = view.tasks.find((entry) => entry.task.task_id === targetTaskId)!
      const latest = view.tasks.find((entry) => entry.task.task_id === row.task.conversation!.latestTaskId) ?? row
      const entry = await window.harness.forkSession({
        scopeId: local.scopeId,
        generation: local.generation,
        projectId: latest.task.project_id,
        conversationId: row.task.conversation!.id,
        taskId: latest.task.task_id,
        taskVersion: latest.task.task_version,
        attempt: latest.task.attempt,
        requestId: crypto.randomUUID(),
      })
      if (entry.source?.mode !== 'fake') return ''
      const testHarness = window.harness.testHarness
      if (!testHarness) throw new Error('Test harness unavailable')
      const task = await testHarness.createFakeTask({
        scopeId: local.scopeId,
        generation: local.generation,
        projectId: latest.task.project_id,
        confirmLocalInputs: true,
        agent: { prompt: 'Harness fake fork' },
        sessionId: entry.id,
      })
      const after = await window.harness.getTaskView({ scopeId: local.scopeId, generation: local.generation })
      return after.tasks.some((item) => item.task.task_id === task.taskId && item.task.mode === 'fake') ? entry.id : ''
    }, taskId)
    expect(fakeFork).not.toBe('')
    console.log('WORKBENCH_ELECTRON_OK B01 project, Pi input, continuation, harness fake fork task, A/B/A persistence, isolation and startup theme')
  } finally {
    try {
      if (app) await closeDesktop(app)
    } finally {
      await rm(profile, { recursive: true, force: true })
    }
  }
}

/** Cancel a main-owned permission expansion; rejected confirmation must leave persisted permissions unchanged. */
const runB02 = async (): Promise<void> => {
  const profile = await mkdtemp(join(tmpdir(), 'TwilightHarness-workbench-'))
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  let app: ElectronApplication | undefined
  try {
    const projectFolder = join(profile, '权限取消验收')
    await mkdir(projectFolder, { recursive: true })
    app = await launchDesktop(root, profile, { entry: 'harness' })
    const page = await app.firstWindow()
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as unknown as typeof dialog.showOpenDialog
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
    }, projectFolder)
    await page.context().setOffline(true)
    await waitForInteractive(page, { testHarness: true })
    const created = await page.evaluate(async () => {
      const snapshot = await window.harness.getLocalSnapshot()
      await window.harness.openProjectFolder({ scopeId: snapshot.scopeId, generation: snapshot.generation, expectedRevision: snapshot.revision })
      const next = await window.harness.getLocalSnapshot()
      const project = next.projects[0]!
      return window.harness.setLocalPermissions({
        scopeId: next.scopeId,
        generation: next.generation,
        expectedRevision: next.revision,
        projectId: project.id,
        permissions: { ...project.permissions, fileAccess: false },
      })
    })
    expect(created.projects).toHaveLength(1)
    expect(created.projects[0]!.permissions.fileAccess).toBe(false)
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as typeof dialog.showMessageBox
    })
    const result = await page.evaluate(async () => {
      const next = await window.harness.getLocalSnapshot()
      const project = next.projects[0]!
      let rejection = ''
      try {
        await window.harness.setLocalPermissions({
          scopeId: next.scopeId,
          generation: next.generation,
          expectedRevision: next.revision,
          projectId: project.id,
          permissions: { ...project.permissions, fileAccess: true },
        })
      } catch (error: unknown) {
        rejection = error instanceof Error ? error.message : String(error)
      }
      return { rejection, after: await window.harness.getLocalSnapshot() }
    })
    expect(result.rejection).toMatch(/取消/u)
    expect(result.after.projects[0]!.permissions.fileAccess).toBe(false)
    expect(result.after.projects).toHaveLength(1)
    console.log('WORKBENCH_ELECTRON_OK B02 cancelled permission confirmation leaves state unchanged')
  } finally {
    try {
      if (app) await closeDesktop(app)
    } finally {
      await rm(profile, { recursive: true, force: true })
    }
  }
}

/** Verify the trusted renderer has no Node globals and blocks popups/external navigation. */
const runB03 = async (): Promise<void> => {
  const profile = await mkdtemp(join(tmpdir(), 'TwilightHarness-workbench-'))
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  let app: ElectronApplication | undefined
  try {
    app = await launchDesktop(root, profile)
    const page = await app.firstWindow()
    await page.context().setOffline(true)
    await waitForInteractive(page, { testHarness: false })
    const original = page.url()
    const bridge = await page.evaluate(() => ({
      requireType: typeof (window as unknown as { require?: unknown }).require,
      processType: typeof (window as unknown as { process?: unknown }).process,
      popup: window.open('https://example.com/', '_blank') === null,
      testHarness: window.harness.testHarness,
    }))
    expect(bridge).toEqual({ requireType: 'undefined', processType: 'undefined', popup: true, testHarness: undefined })
    await page.evaluate(() => {
      const anchor = document.createElement('a')
      anchor.href = 'https://example.com/'
      anchor.textContent = 'escape'
      document.body.append(anchor)
      anchor.click()
    })
    await page.waitForTimeout(300)
    expect(page.url()).toBe(original)
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
    console.log('WORKBENCH_ELECTRON_OK B03 renderer blocks Node globals, popups and external navigation')
  } finally {
    try {
      if (app) await closeDesktop(app)
    } finally {
      await rm(profile, { recursive: true, force: true })
    }
  }
}

/** Stale task command admission is rejected in main without mutating the persisted task. */
const runB04 = async (): Promise<void> => {
  const profile = await mkdtemp(join(tmpdir(), 'TwilightHarness-workbench-'))
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  let app: ElectronApplication | undefined
  try {
    const projectFolder = join(profile, '命令边界验收')
    await mkdir(projectFolder, { recursive: true })
    app = await launchHarness(root, profile)
    const page = await app.firstWindow()
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as unknown as typeof dialog.showOpenDialog
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
    }, projectFolder)
    await page.context().setOffline(true)
    await waitForInteractive(page, { testHarness: true })
    const result = await page.evaluate(async () => {
      const snapshot = await window.harness.getLocalSnapshot()
      const testHarness = window.harness.testHarness
      if (!testHarness) throw new Error('Test harness unavailable')
      await window.harness.openProjectFolder({ scopeId: snapshot.scopeId, generation: snapshot.generation, expectedRevision: snapshot.revision })
      const created = await window.harness.getLocalSnapshot()
      const project = created.projects[0]!
      await window.harness.setLocalPermissions({
        scopeId: created.scopeId,
        generation: created.generation,
        expectedRevision: created.revision,
        projectId: project.id,
        permissions: { ...project.permissions, fileAccess: true },
      })
      const task = await testHarness.createFakeTask({
        scopeId: created.scopeId,
        generation: created.generation,
        projectId: project.id,
        confirmLocalInputs: true,
        agent: { prompt: '边界验收' },
      })
      const view = await window.harness.getTaskView({ scopeId: created.scopeId, generation: created.generation })
      const row = view.tasks.find((entry) => entry.task.task_id === task.taskId)!
      const receipt = await window.harness.sendTaskCommand({
        scopeId: created.scopeId,
        generation: created.generation,
        command: {
          command_id: crypto.randomUUID(),
          task_id: task.taskId,
          task_version: row.task.task_version + 1,
          expected_revision: row.task.revision,
          expected_state: row.task.phase,
          expires_at: Date.now() + 60000,
          action: { kind: 'continue', project_version: row.current_project_version },
        },
      })
      const after = await window.harness.getTaskView({ scopeId: created.scopeId, generation: created.generation })
      return { receipt, before: row.task, after: after.tasks.find((entry) => entry.task.task_id === task.taskId)!.task }
    })
    expect(result.receipt.result.status).toBe('rejected')
    expect(result.receipt.result.reason).toBe('version_changed')
    expect(result.after.phase).toBe(result.before.phase)
    expect(result.after.task_version).toBe(result.before.task_version)
    console.log('WORKBENCH_ELECTRON_OK B04 stale command receipt rejected without task mutation')
  } finally {
    try {
      if (app) await closeDesktop(app)
    } finally {
      await rm(profile, { recursive: true, force: true })
    }
  }
}

/** Formal entry: missing model configuration opens guidance, hides simulation controls and refuses task creation. */
const runB05 = async (): Promise<void> => {
  const profile = await mkdtemp(join(tmpdir(), 'TwilightHarness-workbench-'))
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  let app: ElectronApplication | undefined
  try {
    const projectFolder = join(profile, '无模型验收')
    await mkdir(projectFolder, { recursive: true })
    app = await launchDesktop(root, profile)
    const page = await app.firstWindow()
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as unknown as typeof dialog.showOpenDialog
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
    }, projectFolder)
    await page.context().setOffline(true)
    page.setDefaultTimeout(20000)
    await waitForInteractive(page, { testHarness: false })
    await expect(page.getByRole('button', { name: /模拟模式/u })).toHaveCount(0)
    await expect(page.locator('body')).not.toContainText('模拟')
    await page.getByRole('button', { name: '打开文件夹', exact: true }).click()
    await expect(page.getByRole('button', { name: '无模型验收', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: '配置模型后开始任务', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: '配置模型', exact: true })).toBeVisible()
    await expect(page.getByRole('textbox', { name: '任务要求' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '创建本机任务', exact: true })).toHaveCount(0)
    await expect(page.getByRole('combobox', { name: /模拟|模式/u })).toHaveCount(0)
    const attempted = await page.evaluate(async () => {
      const snapshot = await window.harness.getLocalSnapshot()
      const project = snapshot.projects[0]!
      await window.harness.setLocalPermissions({
        scopeId: snapshot.scopeId,
        generation: snapshot.generation,
        expectedRevision: snapshot.revision,
        projectId: project.id,
        permissions: { ...project.permissions, modelSend: true },
      })
      let rejection = ''
      try {
        await window.harness.createLocalTask({
          scopeId: snapshot.scopeId,
          generation: snapshot.generation,
          projectId: project.id,
          confirmLocalInputs: true,
          agent: { prompt: '无模型尝试' },
        })
      } catch (error: unknown) {
        rejection = error instanceof Error ? error.message : String(error)
      }
      const after = await window.harness.getLocalSnapshot()
      return { rejection, tasks: (await window.harness.getTaskView({ scopeId: after.scopeId, generation: after.generation })).tasks }
    })
    expect(attempted.rejection).not.toBe('')
    expect(attempted.tasks).toEqual([])
    console.log('WORKBENCH_ELECTRON_OK B05 missing model guidance, no simulation UI and no task creation')
  } finally {
    try {
      if (app) await closeDesktop(app)
    } finally {
      await rm(profile, { recursive: true, force: true })
    }
  }
}

/** Run one named workbench scenario through the real production or separately assembled harness entrypoints. */
export const runWorkbenchScenario = async (scenario: string): Promise<void> => {
  switch (scenario) {
    case 'B01':
      return runB01()
    case 'B02':
      return runB02()
    case 'B03':
      return runB03()
    case 'B04':
      return runB04()
    case 'B05':
      return runB05()
    default:
      throw new Error(`Supported scenarios: B01, B02, B03, B04, B05 (received ${scenario})`)
  }
}

/** Backward-compatible default entrypoint for the primary end-to-end journey. */
export const runWorkbenchChecks = (): Promise<void> => runB01()
