import { createBuiltinPlugins } from '../../src/app/plugin-runtime.ts'
import { openProfileResources, type ProfileResources } from '../../src/app/profile-resources.ts'
import { initializeProfile } from '../../src/profile/directory.ts'
import { createTaskController, type TaskController } from '../../src/execution/control/task-controller.ts'

export interface InboxProfile {
  resources: ProfileResources
  controller: TaskController
  close: () => Promise<void>
}

/** Keep admission, checkpoints, blobs and Session records real; no credentials or external Runtime are needed. */
export const openInboxProfile = async (directory: string, options: { allowFakeModel?: boolean } = {}): Promise<InboxProfile> => {
  const identity = { profileId: 'inbox', deviceId: 'device' }
  initializeProfile(directory, identity)
  const { resources, storage } = await openProfileResources(
    createBuiltinPlugins(),
    directory,
    identity,
    {
      isAsyncEncryptionAvailable: async () => false,
      encryptStringAsync: async (): Promise<never> => {
        throw new Error('Inbox tests do not encrypt credentials')
      },
      decryptStringAsync: async (): Promise<never> => {
        throw new Error('Inbox tests do not decrypt credentials')
      },
    },
    process.platform,
    (): void => {},
    { allowFakeModel: options.allowFakeModel ?? true },
  )
  const controller = createTaskController({ resources, deviceId: identity.deviceId, verify: async (): Promise<void> => resources.assertScope(resources.scope) })
  resources.taskControl = controller
  return {
    resources,
    controller,
    close: async (): Promise<void> => {
      await controller.close()
      await storage.seal()
      await storage.release()
    },
  }
}
