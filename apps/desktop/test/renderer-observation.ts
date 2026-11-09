import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import type { Page } from '@playwright/test'

/** Bundle the renderer-owned regression entry in memory; never rebuild or replace desktop artifacts. */
export const runRendererObservationChecks = async (page: Page): Promise<void> => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../../renderer/test/observation-harness.tsx', import.meta.url))],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    jsx: 'automatic',
    // The isolated harness checks behavior; the parent application owns production styles.
    loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"development"' },
  })
  await page.evaluate((): void => {
    const frame = document.createElement('iframe')
    frame.name = 'renderer-observation'
    document.body.append(frame)
  })
  try {
    const frame = page.frame('renderer-observation')!
    await frame.evaluate(bundle.outputFiles[0]!.text)
    const passed = await frame.evaluate(async (): Promise<string[]> => {
      const runner = Reflect.get(window, 'runObservationChecks') as () => Promise<string[]>
      return runner()
    })
    console.log(`RENDERER_OBSERVATION_OK ${passed.join('; ')}`)
  } finally {
    await page.locator('iframe[name="renderer-observation"]').evaluate((frame): void => frame.remove())
  }
}
