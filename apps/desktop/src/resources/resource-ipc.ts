import { ipcMain, shell, type BrowserWindow } from 'electron'
import {
  resourceChannels,
  ResourceScopeSchema,
  ResourceReadInput,
  SaveResourceLayoutInput,
  ResourceListSchema,
  ResourceContentSchema,
  ResourceLayoutViewSchema,
  normalizeResourceLayout,
  parseDto,
  OpenWebLinkInput,
  webLinkUrl,
  PresentedFilesInput,
  OpenSourceFileInput,
  ResourceCancelInput,
  PrepareHtmlPreviewInput,
  PreviewLocationSchema,
} from '@workspace/shared'
import { createIpcRegistration } from '../ipc/ipc-registration.ts'
import type { ProfileController } from '../app/profile-controller.ts'
import type { ProfileResources } from '../app/profile-services.ts'
import { listResources, readResource, resourceTaskIds, checkedResourceLayout, listPresentedFiles, resourceFileTarget, authorizeTurnChanges } from './workspace/resource-workspace.ts'
import { workspaceChangesExpired } from './workspace/workspace-changes.ts'
import { ToolExecutionError } from '../tools/tool-registry.ts'
import { createFilePreviewRuntime } from './preview/file-preview-runtime.ts'
import { FilePreviewError } from './preview/file-preview-error.ts'
import { createPreviewDocuments, previewRequestKey } from './preview/preview-documents.ts'
import { probeWorkspaceFile, workspaceVersion } from './workspace/workspace-fs.ts'
import type { RuntimeResolver } from '../primary-runtime/runtime-resolver.ts'

/** Register a small resource service, retaining existing sender, account and serialized main boundaries. */
export const registerResourceIpc = (controller: ProfileController, window: BrowserWindow, url: string, runtime: Pick<RuntimeResolver, 'resolve'>): (() => Promise<void>) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  const reads = new Map<string, AbortController>()
  const conversions = createFilePreviewRuntime(runtime)
  const documents = createPreviewDocuments(window, (input, version) =>
    controller.use((resources): void => {
      const target = resourceFileTarget(resources, input, input.resource)
      const current = probeWorkspaceFile(target.path)
      if (!current || workspaceVersion(current) !== version) throw new FilePreviewError('源文件已变化，请重新加载预览。')
    }),
  )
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

  registration.input(resourceChannels.openWeb, OpenWebLinkInput, (input) =>
    use(async (resources): Promise<{ opened: true }> => {
      resourceTaskIds(resources, input)
      const destination = webLinkUrl(input.url)
      if (!destination) throw new Error('Unsupported web destination')
      await shell.openExternal(destination)
      return { opened: true }
    }),
  )
  registration.input(resourceChannels.list, ResourceScopeSchema, (input) => use((resources) => parseDto(ResourceListSchema, listResources(resources, input))))
  registration.input(resourceChannels.presented, PresentedFilesInput, (input) => use((resources) => parseDto(ResourceListSchema, listPresentedFiles(resources, input))))
  registration.input(resourceChannels.openSource, OpenSourceFileInput, (input) =>
    use(async (resources): Promise<{ opened: true }> => {
      const target = resourceFileTarget(resources, input, input.resource)
      const error = await shell.openPath(target.path)
      if (error) throw new Error('系统应用未能打开源文件。')
      return { opened: true }
    }),
  )
  registration.input(resourceChannels.cancel, ResourceCancelInput, (input) => {
    const key = previewRequestKey(input)
    const read = reads.get(key)
    read?.abort()
    const released = documents.release(key)
    return { cancelled: !!read || released }
  })
  registration.input(resourceChannels.html, PrepareHtmlPreviewInput, async (input) => {
    const key = previewRequestKey(input)
    const abort = new AbortController()
    if (reads.has(key)) throw new Error('Duplicate resource request')
    reads.set(key, abort)
    try {
      return await use((resources) => parseDto(PreviewLocationSchema, { url: documents.html(resources, input, abort.signal) }))
    } finally {
      if (reads.get(key) === abort) reads.delete(key)
    }
  })
  registration.input(resourceChannels.read, ResourceReadInput, async (input) => {
    const key = previewRequestKey(input)
    const abort = new AbortController()
    if (input.requestId && reads.has(key)) throw new Error('Duplicate resource request')
    if (input.requestId) reads.set(key, abort)
    try {
      // A conversion must not occupy the application's mutation queue. Rejoin it to authorize publication.
      const resources = await use((resources) => resources)
      return await checked(async () => {
        const content = await readResource(resources, input, abort.signal, { runtime: conversions, publishPdf: (bytes, version) => documents.pdf(input, version, bytes) })
        return use((current) => {
          abort.signal.throwIfAborted()
          if (current !== resources || current.scope.scopeId !== input.scopeId || current.scope.generation !== input.generation) throw new Error('Resource scope expired')
          if (input.resource.kind === 'presented-file' || input.resource.kind === 'workspace-file') resourceFileTarget(current, input, input.resource)
          if (input.resource.kind === 'turn-changes' && !authorizeTurnChanges(current, input, input.resource))
            return parseDto(ResourceContentSchema, { kind: 'turn-changes-unavailable', reason: workspaceChangesExpired })
          return parseDto(ResourceContentSchema, content)
        })
      })
    } catch (error) {
      documents.release(key)
      throw error
    } finally {
      if (reads.get(key) === abort) reads.delete(key)
    }
  })
  registration.input(resourceChannels.load, ResourceScopeSchema, (input) =>
    use((resources) => {
      resourceTaskIds(resources, input)
      const stored = resources.loadPreferences(input).preferences.resources?.find((entry): boolean => entry.projectId === input.projectId && entry.conversationId === input.conversationId)?.layout
      const layout = stored ? normalizeResourceLayout(stored) : null
      return parseDto(ResourceLayoutViewSchema, { layout, repaired: !!stored && JSON.stringify(stored) !== JSON.stringify(layout) })
    }),
  )
  registration.input(resourceChannels.save, SaveResourceLayoutInput, (input) =>
    use(async (resources) => {
      const layout = checkedResourceLayout(resources, input, input.layout)
      const preferences = resources.loadPreferences(input)
      await resources.savePreferences({ ...resources.scope, expectedRevision: preferences.revision, preferences: preferences.preferences }, undefined, {
        projectId: input.projectId,
        conversationId: input.conversationId,
        layout,
      })
      return parseDto(ResourceLayoutViewSchema, { layout, repaired: false })
    }),
  )
  let disposal: Promise<void> | undefined
  return (): Promise<void> => {
    if (disposal) return disposal
    registration.dispose()
    reads.forEach((read) => read.abort())
    reads.clear()
    documents.close()
    return (disposal = conversions.close())
  }
}
