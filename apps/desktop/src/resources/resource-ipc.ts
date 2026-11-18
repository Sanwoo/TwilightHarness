import { normalizeResourceLayout, resourceMethods, webLinkUrl } from '@workspace/shared/resources'
import { ipcMain, shell, type BrowserWindow } from 'electron'
import type { ProfileController } from '../app/profile-controller.ts'
import type { ProfileResources } from '../app/profile-resources.ts'
import { createIpcRegistration } from '../app/ipc/ipc-registration.ts'
import type { RuntimeResolver } from '../platform/primary-runtime/runtime-resolver.ts'
import { ToolExecutionError } from '../execution/tools/tool-registry.ts'
import { FilePreviewError } from './preview/file-preview-error.ts'
import { createResourceReader } from './resource-reader.ts'
import { checkedResourceLayout, listPresentedFiles, listPresentedTurns, listResources, resourceFileTarget, resourceTaskIds } from './resource-service.ts'

/** Register a small resource service, retaining existing sender, account and serialized main boundaries. */
export const registerResourceIpc = (controller: ProfileController, window: BrowserWindow, url: string, runtime: Pick<RuntimeResolver, 'resolve'>): (() => Promise<void>) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  const contents = window.webContents
  const reader = createResourceReader({ use: controller.use, runtime, protocol: contents.session.protocol })
  /** Keep filesystem paths and backend errors out of the resource bridge. */
  const checked = async <T>(operation: () => T | Promise<T>): Promise<T> => {
    try {
      return await operation()
    } catch (error: unknown) {
      if (error instanceof FilePreviewError) throw new Error(error.message, { cause: error })
      if (error instanceof ToolExecutionError) {
        const messages: Record<string, string> = {
          FS_NOT_FOUND: '源文件已移动、删除或不存在。',
          FS_NOT_REGULAR_FILE: '来源不是普通文件，不能使用目录或最终符号链接。',
          FS_ACCESS_DENIED: '源文件不可访问，请检查文件权限与 Session 目录授权。',
          FS_NOT_TEXT: '此文件无法作为 UTF-8 纯文本预览，可用系统应用打开。',
          FS_SIZE_LIMIT: '文件超过预览大小上限（完整文件 32 MiB、表格 16 MiB、单项 HTML 资产 4 MiB），可查看源码或用系统应用打开。',
          FS_STALE_VERSION: '源文件已变化，请重新加载预览。',
          FS_NOT_IMAGE: '图片必须是有效的 PNG 或 JPEG 文件。',
        }
        if (messages[error.code]) throw new Error(messages[error.code], { cause: error })
      }
      throw new Error('资源操作未完成：请检查 Profile、会话、来源授权、版本或本机存储，然后重试。', { cause: error })
    }
  }
  const use = <T>(operation: (resources: ProfileResources) => T | Promise<T>): Promise<T> => checked(() => controller.use(operation))

  registration.method(resourceMethods.openWebLink, (input) =>
    use(async (resources): Promise<{ opened: true }> => {
      resourceTaskIds(resources, input)
      const destination = webLinkUrl(input.url)
      if (!destination) throw new Error('Unsupported web destination')
      await shell.openExternal(destination)
      return { opened: true }
    }),
  )
  registration.method(resourceMethods.listResources, (input) => use((resources) => listResources(resources, input)))
  registration.method(resourceMethods.listPresentedTurns, (input) => use((resources) => listPresentedTurns(resources, input)))
  registration.method(resourceMethods.listPresentedFiles, (input) => use((resources) => listPresentedFiles(resources, input)))
  registration.method(resourceMethods.openSourceFile, (input) =>
    use(async (resources): Promise<{ opened: true }> => {
      const target = resourceFileTarget(resources, input, input.resource)
      const error = await shell.openPath(target.path)
      if (error) throw new Error('系统应用未能打开源文件。')
      return { opened: true }
    }),
  )
  registration.method(resourceMethods.cancelResourceRead, (input) => reader.cancel(input))
  registration.method(resourceMethods.prepareHtmlPreview, (input) => checked(() => reader.prepareHtml(input)))
  registration.method(resourceMethods.readResource, (input) => checked(() => reader.read(input)))
  registration.method(resourceMethods.loadResourceLayout, (input) =>
    use((resources) => {
      resourceTaskIds(resources, input)
      const stored = resources.loadPreferences(input).preferences.resources?.find((entry): boolean => entry.projectId === input.projectId && entry.conversationId === input.conversationId)?.layout
      const layout = stored ? normalizeResourceLayout(stored) : null
      return { layout, repaired: !!stored && JSON.stringify(stored) !== JSON.stringify(layout) }
    }),
  )
  registration.method(resourceMethods.saveResourceLayout, (input) =>
    use(async (resources) => {
      const layout = checkedResourceLayout(resources, input, input.layout)
      const preferences = resources.loadPreferences(input)
      await resources.savePreferences({ ...resources.scope, expectedRevision: preferences.revision, preferences: preferences.preferences }, undefined, {
        projectId: input.projectId,
        conversationId: input.conversationId,
        layout,
      })
      return { layout, repaired: false }
    }),
  )
  let disposal: Promise<void> | undefined
  const dispose = (): Promise<void> => {
    if (disposal) return disposal
    registration.dispose()
    contents.removeListener('destroyed', destroyed)
    return (disposal = reader.close())
  }
  const destroyed = (): void => {
    void dispose().catch((error: unknown): void => console.error('Resource preview cleanup failed:', error))
  }
  contents.once('destroyed', destroyed)
  return dispose
}
