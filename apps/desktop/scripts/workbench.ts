import { buildDesktopHarness } from './build-harness.ts'
import { runWorkbenchScenario } from '../test/workbench-electron.ts'

await buildDesktopHarness()

const scenarios = ['B01', 'B02', 'B03', 'B04', 'B05']
const args = process.argv.slice(2)
const requested = args[0] === '--scenario' ? args[1] : undefined
if (args.length && (args.length !== 2 || !requested || !scenarios.includes(requested))) {
  throw new Error(`Supported scenarios: --scenario ${scenarios.join('|')}`)
}
const selected = requested ? [requested] : scenarios
for (const scenario of selected) await runWorkbenchScenario(scenario)
