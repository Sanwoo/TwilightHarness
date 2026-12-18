import { parseDto } from '@workspace/shared/common'
import {
  ResourceContentSchema,
  type PrepareHtmlPreviewInput,
  type PreviewLocationSchema,
  type ResourceCancelInput,
  type ResourceContent,
  type ResourceReadRequest,
  type ResourceScope,
} from '@workspace/shared/resources'
import type { Protocol } from 'electron'
import { randomUUID } from 'node:crypto'
import type { Static } from 'typebox'
import type { RuntimeResolver } from '../platform/primary-runtime/runtime-resolver.ts'
import { FilePreviewError } from './preview/file-preview-error.ts'
import { createOfficePreviewRuntime } from './preview/office-preview-runtime.ts'
import { createPreviewDocuments, previewRequestKey } from './preview/preview-documents.ts'
import { authorizeTurnChanges, readResource, resourceFileTarget, type ResourceResources } from './resource-service.ts'
import { workspaceChangesExpired } from './workspace/workspace-changes.ts'
import { probeWorkspaceFile, workspaceVersion } from './workspace/workspace-fs.ts'

interface Options {
  use: <T>(operation: (resources: ResourceResources) => T | Promise<T>) => Promise<T>
  runtime: Pick<RuntimeResolver, 'resolve'>
  protocol: Pick<Protocol, 'handle' | 'unhandle'>
  onPreviewRelease?: (url: string) => void
}
export interface ResourceReader {
  read: (input: ResourceReadRequest) => Promise<ResourceContent>
  prepareHtml: (input: Static<typeof PrepareHtmlPreviewInput>) => Promise<Static<typeof PreviewLocationSchema>>
  /** Check that a preview URL belongs to an active, bounded package owned by this reader. */
  hasPreview: (url: string) => boolean
  authorizePreview: (url: string) => Promise<void>
  releasePreview: (url: string, windowOnly?: boolean) => boolean
  cancel: (input: Static<typeof ResourceCancelInput>) => { cancelled: boolean }
  /** Drop renderer-owned reads and preview documents without closing the session protocol; used on reload/crash. */
  reset: () => void
  close: () => Promise<void>
}

/** Window-owned reads retain request identity through publication, cancellation and teardown. */
export const createResourceReader = (options: Options): ResourceReader => {
  const lifetime = new AbortController()
  const reads = new Map<string, AbortController>()
  const jobs = new Set<Promise<unknown>>()
  const track = async <Result>(job: Promise<Result>): Promise<Result> => {
    jobs.add(job)
    try {
      return await job
    } finally {
      jobs.delete(job)
    }
  }
  const conversions = createOfficePreviewRuntime(options.runtime)
  const documents = createPreviewDocuments(
    {
      handle: (scheme, handler) => options.protocol.handle(scheme, (request) => track(Promise.resolve(handler(request)))),
      unhandle: (scheme) => options.protocol.unhandle(scheme),
    },
    (input, version) =>
      options.use((resources): void => {
        const target = resourceFileTarget(resources, input, input.resource)
        const current = probeWorkspaceFile(target.path)
        if (!current || workspaceVersion(current) !== version) throw new FilePreviewError('源文件已变化，请重新加载预览。')
      }),
    (url) => options.onPreviewRelease?.(url),
  )
  let closing: Promise<void> | undefined

  const run = async <Input extends ResourceScope & { requestId?: string }, Result>(
    input: Input,
    operation: (input: Input & { requestId: string }, signal: AbortSignal) => Promise<Result>,
  ): Promise<Result> => {
    lifetime.signal.throwIfAborted()
    const request = { ...input, requestId: input.requestId ?? randomUUID() }
    const key = previewRequestKey(request)
    // Rejected admission owns nothing and must not release another request's documents.
    if (reads.has(key)) throw new Error('Duplicate resource request')
    const abort = new AbortController()
    const signal = AbortSignal.any([abort.signal, lifetime.signal])
    reads.set(key, abort)
    const job = (async (): Promise<Result> => {
      try {
        return await operation(request, signal)
      } catch (error) {
        if (reads.get(key) === abort) documents.release(key)
        throw error
      } finally {
        if (reads.get(key) === abort) reads.delete(key)
      }
    })()
    return track(job)
  }

  return {
    read: (input) =>
      run(input, async (request, signal): Promise<ResourceContent> => {
        // Conversion stays outside the Profile queue; only capture and publication rejoin it.
        const resources = await options.use((resources) => resources)
        const content = await readResource(resources, request, signal, {
          runtime: conversions,
          publishPdf: (bytes, version) => {
            signal.throwIfAborted()
            return documents.pdf(request, version, bytes)
          },
        })
        return options.use((current): ResourceContent => {
          signal.throwIfAborted()
          if (current !== resources || current.scope.scopeId !== request.scopeId || current.scope.generation !== request.generation) throw new Error('Resource scope expired')
          if (request.resource.kind === 'presented-file' || request.resource.kind === 'workspace-file') resourceFileTarget(current, request, request.resource)
          if (request.resource.kind === 'turn-changes') {
            const authorized = authorizeTurnChanges(current, request, request.resource)
            if (!authorized) return { kind: 'turn-changes-unavailable', reason: workspaceChangesExpired }
            if ('kind' in authorized) return authorized
          }
          return parseDto(ResourceContentSchema, content)
        })
      }),
    prepareHtml: (input) => run(input, (request, signal) => options.use((resources) => ({ url: documents.html(resources, request, signal) }))),
    hasPreview: (url) => documents.has(url),
    authorizePreview: (url) => documents.authorize(url),
    releasePreview: (url, windowOnly = false) => documents.releaseUrl(url, windowOnly),
    cancel: (input) => {
      const key = previewRequestKey(input)
      const read = reads.get(key)
      read?.abort()
      const released = documents.release(key)
      return { cancelled: !!read || released }
    },
    reset: (): void => {
      reads.forEach((abort) => abort.abort())
      reads.clear()
      documents.clear()
    },
    close: (): Promise<void> => {
      if (closing) return closing
      lifetime.abort()
      reads.clear()
      // Revoke documents synchronously, but drain every branch even if cleanup itself fails.
      const documentsClosed = (async (): Promise<void> => documents.close())()
      return (closing = Promise.all([Promise.allSettled([...jobs]), Promise.allSettled([documentsClosed, conversions.close()])]).then(([, cleanup]): void => {
        const failure = cleanup.find((result) => result.status === 'rejected')
        if (failure) throw failure.reason
      }))
    },
  }
}
