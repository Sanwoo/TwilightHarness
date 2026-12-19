import { normalizeResourceLayout, resourceMethods, webLinkUrl } from '@workspace/shared/resources'
import { BrowserWindow, ipcMain, shell } from 'electron'
import type { TrustedConfirmation } from '../kernel/policy/index.ts'
import type { ProfileController } from '../kernel/contracts/controller.ts'
import { createIpcRegistration } from '../platform/ipc/ipc-registration.ts'
import { installPreviewWindowPolicy } from '../platform/electron/window-policy.ts'
import { openSourceFileGuarded, openWebLinkGuarded } from '../app/privileged-actions/index.ts'
import type { RuntimeResolver } from '../platform/primary-runtime/runtime-resolver.ts'
import { ToolExecutionError } from '../execution/tools/tool-registry.ts'
import { FilePreviewError } from './preview/file-preview-error.ts'
import { LocalOperationError } from '../storage/local-error.ts'
import { createResourceReader, type ResourceReader } from './resource-reader.ts'
import { checkedResourceLayout, listPresentedTurns, listResources, resourceOpenTarget, resourceTaskIds } from './resource-service.ts'

interface ResourceIpcContext {
  controller: ProfileController
  registration: ReturnType<typeof createIpcRegistration>
  window: BrowserWindow
  contents: BrowserWindow['webContents']
  previews: Map<string, BrowserWindow>
  reader: ResourceReader
  trusted: TrustedConfirmation
}

const resourceBoundaryMessages: Record<string, string> = {
  FS_NOT_FOUND: '源文件已移动、删除或不存在。',
  FS_NOT_REGULAR_FILE: '来源不是普通文件，不能使用目录或最终符号链接。',
  FS_ACCESS_DENIED: '源文件不可访问，请检查文件权限与 Session 目录授权。',
  FS_NOT_TEXT: '此文件无法作为 UTF-8 纯文本预览，可用系统应用打开。',
  FS_SIZE_LIMIT: '文件超过预览大小上限（完整文件 32 MiB、表格 16 MiB、单项 HTML 资产 4 MiB），可查看源码或用系统应用打开。',
  FS_STALE_VERSION: '源文件已变化，请重新加载预览。',
  FS_NOT_IMAGE: '图片必须是有效的 PNG 或 JPEG 文件。',
}

const createResourceIpcRegistration = (window: BrowserWindow, url: string): ReturnType<typeof createIpcRegistration> =>
  // Keep filesystem paths, backend causes and ToolExecutionError codes inside main.
  createIpcRegistration(ipcMain, window, url, {
    fallback: '资源操作未完成：请检查 Profile、会话、来源授权、版本或本机存储，然后重试。',
    message: (error) => {
      if (error instanceof FilePreviewError || error instanceof LocalOperationError) return error.message
      if (error instanceof ToolExecutionError) return resourceBoundaryMessages[error.code]
      return undefined
    },
    preserveCause: true,
  })

const closePreviewWindow = (previews: Map<string, BrowserWindow>, previewUrl: string): void => {
  const preview = previews.get(previewUrl)
  if (!preview) return
  previews.delete(previewUrl)
  if (!preview.isDestroyed()) preview.destroy()
}

const openPreviewWindow = async (context: ResourceIpcContext, requestedUrl: string): Promise<void> => {
  if (!context.reader.hasPreview(requestedUrl)) throw new FilePreviewError('预览文档已失效或不属于当前授权范围，请重新加载。')
  await context.reader.authorizePreview(requestedUrl)
  const previewUrl = new URL(requestedUrl).href
  const existing = context.previews.get(previewUrl)
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore()
    existing.show()
    existing.focus()
    return
  }
  const preview = new BrowserWindow({
    width: 1100,
    height: 800,
    minWidth: 640,
    minHeight: 480,
    show: true,
    title: 'Twilight Harness 安全预览',
    backgroundColor: '#ffffff',
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      plugins: true,
    },
  })
  context.previews.set(previewUrl, preview)
  const cleanupPreviewPolicy = installPreviewWindowPolicy(preview, previewUrl)
  preview.on('closed', (): void => {
    cleanupPreviewPolicy()
    if (context.previews.get(previewUrl) !== preview) return
    context.previews.delete(previewUrl)
    context.reader.releasePreview(previewUrl, true)
  })
  try {
    await preview.loadURL(previewUrl)
  } catch (error: unknown) {
    cleanupPreviewPolicy()
    if (context.previews.get(previewUrl) === preview) {
      context.previews.delete(previewUrl)
      context.reader.releasePreview(previewUrl, true)
    }
    if (!preview.isDestroyed()) preview.destroy()
    throw error
  }
}

const registerResourceLinkMethods = (context: ResourceIpcContext): void => {
  context.registration.method(resourceMethods.openWebLink, async (input): Promise<{ opened: true }> => {
    await openWebLinkGuarded(
      () =>
        context.controller.use((resources): string => {
          resourceTaskIds(resources, input)
          const value = webLinkUrl(input.url)
          if (!value) throw new Error('Unsupported web destination')
          return value
        }),
      context.trusted,
      (destination) => shell.openExternal(destination),
    )
    return { opened: true }
  })
  context.registration.method(resourceMethods.listResources, (input) => context.controller.use((resources) => listResources(resources, input)))
  context.registration.method(resourceMethods.listPresentedTurns, (input) => context.controller.use((resources) => listPresentedTurns(resources, input)))
  context.registration.method(resourceMethods.openSourceFile, (input) =>
    openSourceFileGuarded(
      () => context.controller.use((resources) => resourceOpenTarget(resources, input, input.resource)),
      context.trusted,
      (path) => shell.openPath(path),
    ),
  )
}

const registerResourceReadMethods = (context: ResourceIpcContext): void => {
  context.registration.method(resourceMethods.cancelResourceRead, (input) => context.reader.cancel(input))
  context.registration.method(resourceMethods.prepareHtmlPreview, (input) => context.reader.prepareHtml(input))
  context.registration.method(resourceMethods.openPreviewWindow, async (input) => {
    await openPreviewWindow(context, input.url)
    return { opened: true as const }
  })
  context.registration.method(resourceMethods.readResource, (input) => context.reader.read(input))
}

const registerResourceLayoutMethods = (context: ResourceIpcContext): void => {
  context.registration.method(resourceMethods.loadResourceLayout, (input) =>
    context.controller.use((resources) => {
      resourceTaskIds(resources, input)
      const stored = resources.loadPreferences(input).preferences.resources?.find((entry): boolean => entry.projectId === input.projectId && entry.conversationId === input.conversationId)?.layout
      const layout = stored ? normalizeResourceLayout(stored) : null
      return { layout, repaired: !!stored && JSON.stringify(stored) !== JSON.stringify(layout) }
    }),
  )
  context.registration.method(resourceMethods.saveResourceLayout, (input) =>
    context.controller.use(async (resources) => {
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
}

const resetPreviewState = (context: ResourceIpcContext): void => {
  context.reader.reset()
  for (const preview of context.previews.values()) if (!preview.isDestroyed()) preview.destroy()
  context.previews.clear()
}

const attachResourceIpcLifecycle = (context: ResourceIpcContext): (() => Promise<void>) => {
  const navigating = (_event: Electron.Event, _url: string, inPlace: boolean, mainFrame: boolean): void => {
    if (mainFrame && !inPlace) resetPreviewState(context)
  }
  const renderGone = (): void => resetPreviewState(context)
  let disposal: Promise<void> | undefined
  const dispose = (): Promise<void> => {
    if (disposal) return disposal
    context.registration.dispose()
    context.contents.removeListener('destroyed', destroyed)
    context.contents.removeListener('did-start-navigation', navigating)
    context.contents.removeListener('render-process-gone', renderGone)
    for (const preview of context.previews.values()) if (!preview.isDestroyed()) preview.destroy()
    context.previews.clear()
    return (disposal = context.reader.close())
  }
  const destroyed = (): void => {
    void dispose().catch((error: unknown): void => console.error('Resource preview cleanup failed:', error))
  }
  context.contents.once('destroyed', destroyed)
  context.contents.on('did-start-navigation', navigating)
  context.contents.on('render-process-gone', renderGone)
  return dispose
}

/** Register a small resource service, retaining existing sender, account and serialized main boundaries. */
export const registerResourceIpc = (
  controller: ProfileController,
  window: BrowserWindow,
  url: string,
  runtime: Pick<RuntimeResolver, 'resolve'>,
  trusted: TrustedConfirmation,
): (() => Promise<void>) => {
  const registration = createResourceIpcRegistration(window, url)
  const contents = window.webContents
  const previews = new Map<string, BrowserWindow>()
  const reader = createResourceReader({
    use: controller.use,
    runtime,
    protocol: contents.session.protocol,
    onPreviewRelease: (previewUrl): void => closePreviewWindow(previews, previewUrl),
  })
  const context: ResourceIpcContext = { controller, registration, window, contents, previews, reader, trusted }
  registerResourceLinkMethods(context)
  registerResourceReadMethods(context)
  registerResourceLayoutMethods(context)
  return attachResourceIpcLifecycle(context)
}
