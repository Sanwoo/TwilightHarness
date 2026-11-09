import { runWorkbenchChecks } from '../test/workbench-electron.ts'

const args = process.argv.slice(2)
if (args.length && (args.length !== 2 || args[0] !== '--scenario' || args[1] !== 'B01')) throw new Error('Supported scenario: --scenario B01')
await runWorkbenchChecks()
