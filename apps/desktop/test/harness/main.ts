import { testHarnessMethods } from '@workspace/shared/shell'
import { ipcMain } from 'electron'
import { fileURLToPath } from 'node:url'
import { bootstrapDesktop } from '../../src/bootstrap.ts'
import { createIpcRegistration } from '../../src/platform/ipc/ipc-registration.ts'

bootstrapDesktop({
  allowFakeModel: true,
  preloadPath: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
  registerHarnessIpc: ({ controller, window, documentUrl }) => {
    const registration = createIpcRegistration(ipcMain, window, documentUrl)
    registration.method(testHarnessMethods.createFakeTask, (input) =>
      controller.use(async (resources) => {
        resources.assertScope(input)
        if (!resources.taskControl) throw new Error('Local task scope expired')
        return resources.taskControl.create(input.projectId, { ...input.agent, mode: 'fake' }, input.forkId, input.worktree, input.sessionId)
      }),
    )
    return registration.dispose
  },
})
