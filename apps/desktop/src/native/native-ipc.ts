import { ipcMain, type BrowserWindow } from 'electron'
import {
  NativeConsentInput,
  NativeDiscoverInput,
  NativeExecuteInput,
  NativeImageInput,
  NativeInspectInput,
  NativePermissionInput,
  NativeRevokeInput,
  ResourceScopeSchema,
  nativeChannels,
  type ResourceScope,
  type ImageAttachmentRef,
} from '@workspace/shared'
import { createIpcRegistration } from '../ipc/ipc-registration.ts'
import type { ProfileController } from '../app/profile-controller.ts'
import type { NativeService } from './native-service.ts'
import { resourceTaskIds } from '../resources/workspace/resource-workspace.ts'

/** The renderer selects fixed native operations; it never supplies a helper path, command or storage key. */
export const registerNativeIpc = (native: NativeService, controller: ProfileController, window: BrowserWindow, url: string): (() => Promise<void>) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  const guard = (scope: ResourceScope): Promise<void> =>
    controller.use((resources): void => {
      resourceTaskIds(resources, scope)
    })
  registration.noInput(nativeChannels.status, native.status)
  registration.input(nativeChannels.discover, NativeDiscoverInput, (input) => native.discover(input.query))
  registration.input(nativeChannels.inspect, NativeInspectInput, (input) => native.inspect(input.selector))
  registration.input(nativeChannels.consent, NativeConsentInput, (input) => native.consent(input.selectionId, input.decision))
  registration.input(nativeChannels.revoke, NativeRevokeInput, (input) => native.revoke(input.id))
  registration.input(nativeChannels.permission, NativePermissionInput, (input) => native.permission(input.permission, input.action))
  registration.input(nativeChannels.execute, NativeExecuteInput, async ({ scope, input }) => {
    await guard(scope)
    return native
      .bind({
        sessionId: scope.conversationId,
        signal: new AbortController().signal,
        guard: () => guard(scope),
        saveImages: (images) =>
          controller.use(async (resources): Promise<ImageAttachmentRef[]> => {
            resourceTaskIds(resources, scope)
            if (!resources.projectSnapshot(scope.projectId)?.permissions.fileAccess) throw new Error('截图保存需要项目文件访问许可。')
            const files = await resources.importChatImages({ ...resources.scope, projectId: scope.projectId }, images)
            return files.map((file) => file.image!)
          }),
      })
      .execute(input)
  })
  registration.input(nativeChannels.view, ResourceScopeSchema, async (scope) => {
    await guard(scope)
    return native.view(scope.conversationId)
  })
  registration.input(nativeChannels.image, NativeImageInput, ({ scope, ref }) =>
    controller.use((resources) => {
      resourceTaskIds(resources, scope)
      native.authorizeImage(scope.conversationId, ref)
      if (!resources.projectSnapshot(scope.projectId)?.permissions.fileAccess) throw new Error('截图访问许可已撤销。')
      const image = resources.readImageAttachment(scope.projectId, ref)
      return { data: image.data.toString('base64'), mediaType: image.mediaType }
    }),
  )
  registration.input(nativeChannels.cancel, ResourceScopeSchema, async (scope): Promise<void> => {
    await guard(scope)
    await native.cancel(scope.conversationId)
  })
  const suspend = (): void => {
    void native.suspend().catch((): void => {})
  }
  const navigating = (details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>): void => {
    if (details.isMainFrame && !details.isSameDocument) suspend()
  }
  window.webContents.on('render-process-gone', suspend)
  window.webContents.on('did-start-navigation', navigating)
  return async (): Promise<void> => {
    registration.dispose()
    window.webContents.removeListener('render-process-gone', suspend)
    window.webContents.removeListener('did-start-navigation', navigating)
    await native.suspend()
  }
}
