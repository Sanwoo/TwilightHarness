import { _electron, expect, type ElectronApplication } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import { closeDesktop, desktopEnvironment, desktopExecutable } from '../test/electron-helpers.ts'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const reportPath = join(repoRoot, 'apps/desktop/coverage/performance-report.json')
const limits = { startupToHarnessMs: 15000, startupToInteractiveMs: 20000, mainMemoryMb: 512, rendererMemoryMb: 1024, totalMemoryMb: 1536 }

/** Launch the production desktop offline, measure startup and memory, then emit a bounded JSON report. */
const run = async (): Promise<void> => {
  const profile = mkdtempSync(join(tmpdir(), 'TwilightHarness-perf-'))
  let app: ElectronApplication | undefined
  try {
    const started = performance.now()
    app = await _electron.launch({
      executablePath: desktopExecutable(),
      args: [join(repoRoot, 'apps/desktop'), '--desktop-smoke', '--profile=A', `--test-user-data=${profile}`],
      env: desktopEnvironment(),
    })
    const page = await app.firstWindow()
    await page.context().setOffline(true)
    await page.waitForFunction((): boolean => !!window.harness, undefined, { timeout: 15000 })
    const startupToHarnessMs = performance.now() - started
    await expect(page.locator('[data-app-ready="true"]')).toBeVisible({ timeout: 15000 })
    await expect(page.getByRole('button', { name: /模拟模式/u })).toHaveCount(0)
    const startupToInteractiveMs = performance.now() - started
    const metrics = await app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics())
    const memory = (type: string): number => metrics.filter((metric) => metric.type === type).reduce((sum, metric) => sum + metric.memory.workingSetSize, 0) / 1024
    const report = {
      generatedAt: new Date().toISOString(),
      platform: process.platform,
      arch: process.arch,
      startupToHarnessMs: Math.round(startupToHarnessMs),
      startupToInteractiveMs: Math.round(startupToInteractiveMs),
      mainMemoryMb: Math.round(memory('Browser') * 10) / 10,
      rendererMemoryMb: Math.round(memory('Tab') * 10) / 10,
      totalMemoryMb: Math.round((metrics.reduce((sum, metric) => sum + metric.memory.workingSetSize, 0) / 1024) * 10) / 10,
      limits,
    }
    mkdirSync(join(repoRoot, 'apps/desktop/coverage'), { recursive: true })
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`)
    console.log(
      `Desktop performance: harness ${report.startupToHarnessMs}ms, interactive ${report.startupToInteractiveMs}ms, main ${report.mainMemoryMb}MB, renderer ${report.rendererMemoryMb}MB, total ${report.totalMemoryMb}MB`,
    )
    const measured = {
      startupToHarnessMs: report.startupToHarnessMs,
      startupToInteractiveMs: report.startupToInteractiveMs,
      mainMemoryMb: report.mainMemoryMb,
      rendererMemoryMb: report.rendererMemoryMb,
      totalMemoryMb: report.totalMemoryMb,
      limits,
    } as Record<keyof typeof limits, number>
    const violations = Object.entries(limits).flatMap(([key, limit]) => (measured[key as keyof typeof limits] > limit ? [`${key} ${measured[key as keyof typeof limits]} exceeds ${limit}`] : []))
    assert.deepEqual(violations, [])
  } finally {
    if (app) await closeDesktop(app).catch((): void => undefined)
    rmSync(profile, { recursive: true, force: true })
  }
}

void run().catch((error: unknown): void => {
  console.error(error)
  process.exitCode = 1
})
