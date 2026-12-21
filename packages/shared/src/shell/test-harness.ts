import type { IpcMethod, IpcMethodsBridge } from '../common/ipc-contract.js'
import { taskMethods } from '../tasks/task-control.js'

/** Marker proving the mounted preload exposes the out-of-product test harness surface. */
export const testHarnessMarker = 'twilight-desktop-test-harness' as const

/** Fixed channels exposed only by the separately assembled test harness preload. */
export const testHarnessChannels = {
  createFakeTask: 'test-harness:create-fake-task',
} as const

/** Test-only operations remain narrow, fixed-channel DTO calls; no raw IPC or execution mode reaches the product bridge. */
export const testHarnessMethods = {
  createFakeTask: {
    channel: testHarnessChannels.createFakeTask,
    input: taskMethods.createLocalTask.input,
    output: taskMethods.createLocalTask.output,
  },
} as const satisfies Record<string, IpcMethod>

export type DesktopTestHarnessBridge = IpcMethodsBridge<typeof testHarnessMethods> & { readonly marker: typeof testHarnessMarker }

/** Narrow marker check shared by the Renderer bridge facade and contract tests. */
export const isTestHarnessMarker = (value: unknown): value is typeof testHarnessMarker => value === testHarnessMarker
