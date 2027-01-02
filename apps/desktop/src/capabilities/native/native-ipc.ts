import { type ImageAttachmentRef, type NativeResult, type NativeToolInput, nativeChannels, nativeMethods } from '@workspace/shared/capabilities'
import { type ResourceScope, ResourceScopeSchema } from '@workspace/shared/resources'
import { ipcMain, type BrowserWindow } from 'electron'
import type { TrustedConfirmation } from '../../kernel/policy/index.ts'
import type { ProfileController } from '../../kernel/contracts/controller.ts'
import { createIpcRegistration } from '../../platform/ipc/ipc-registration.ts'
import { requestNativeOsPermissionGuarded } from '../../app/privileged-actions/index.ts'
import { resourceTaskIds } from '../../resources/resource-service.ts'
import { LocalOperationError, localErrorMessage } from '../../kernel/errors/domain-error.ts'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import type { NativeService } from './native-service.ts'

const verifyNativeScope = (controller: ProfileController, scope: ResourceScope): Promise<void> =>
  controller.use((resources): void => {
    resourceTaskIds(resources, scope)
  })

const executeNativeIpc = async (native: NativeService, controller: ProfileController, scope: ResourceScope, input: NativeToolInput): Promise<NativeResult> => {
  await verifyNativeScope(controller, scope)
  return native
    .bind({
      sessionId: scope.conversationId,
      signal: new AbortController().signal,
      guard: () => verifyNativeScope(controller, scope),
      saveImages: (images) =>
        controller.use(async (resources): Promise<ImageAttachmentRef[]> => {
          resourceTaskIds(resources, scope)
          if (!resources.projectSnapshot(scope.projectId)?.permissions.fileAccess) throw new LocalOperationError('保存截图需要项目「文件访问」权限，请先在项目设置中开启。')
          const files = await resources.importChatImages({ ...resources.scope, projectId: scope.projectId }, images)
          return files.map((file) => file.image!)
        }),
    })
    .execute(input)
}

const readNativeImageIpc = (native: NativeService, controller: ProfileController, scope: ResourceScope, ref: ImageAttachmentRef): Promise<{ data: string; mediaType: string }> =>
  controller.use((resources) => {
    resourceTaskIds(resources, scope)
    native.authorizeImage(scope.conversationId, ref)
    if (!resources.projectSnapshot(scope.projectId)?.permissions.fileAccess) throw new LocalOperationError('截图访问所需的项目「文件访问」权限已撤销，请重新授权。')
    const image = resources.readImageAttachment(scope.projectId, ref)
    return { data: image.data.toString('base64'), mediaType: image.mediaType }
  })

/** The renderer selects fixed native operations; it never supplies a helper path, command or storage key. */
export const registerNativeIpc = (native: NativeService, controller: ProfileController, window: BrowserWindow, url: string, trusted: TrustedConfirmation): (() => Promise<void>) => {
  const registration = createIpcRegistration(ipcMain, window, url, {
    fallback: '原生应用操作失败，请刷新状态后重试。',
    message: (error) => (error instanceof ToolExecutionError ? error.message : localErrorMessage(error, '原生应用操作失败，请刷新状态后重试。')),
  })
  registration.method(nativeMethods.getNativeStatus, native.status)
  registration.method(nativeMethods.requestNativeOsPermission, (input) => requestNativeOsPermissionGuarded(native, trusted, input))
  registration.method(nativeMethods.executeNative, async ({ scope, input }) => executeNativeIpc(native, controller, scope, input))
  registration.method(nativeMethods.getNativeView, async (scope) => {
    await verifyNativeScope(controller, scope)
    return native.view(scope.conversationId)
  })
  registration.method(nativeMethods.getNativeImage, ({ scope, ref }) => readNativeImageIpc(native, controller, scope, ref))
  registration.input(nativeChannels.cancel, ResourceScopeSchema, async (scope): Promise<void> => {
    await verifyNativeScope(controller, scope)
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
