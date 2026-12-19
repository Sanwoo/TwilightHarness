/** Retained format/offset state, cancellable reads, window activation and scroll restoration for resource previews. */

import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { type PreviewFormat, type Resource, type ResourceContent, type ResourceScope, filePreviewFormats, resourceKey } from '@workspace/shared/resources'
import { startResourceRead } from './resource-read.ts'
import { resourceFailureMessage, resourceViewKey, useResourceState, useRetainedResource } from './resource-state.ts'
import { useResourceAccess } from './resource-catalog.ts'
import { cancelHtmlPreview, type ActiveHtmlPreview } from './preview-window.ts'
import { desktopClient } from '../../app/clients/resources.ts'

type PreviewResult = { query: string; content: ResourceContent } | { query: string; error: string }

const usePreviewRetained = (scope: ResourceScope, resource: Resource) => {
  const [{ offsets, format }, retain] = useRetainedResource(scope, resource, (view) => ({ offsets: view.offsets, format: view.format }))
  const setOffsets = (offsets: number[]): void => retain({ offsets })
  const setFormat = (format: PreviewFormat): void => retain({ format })
  return { offsets, format, setOffsets, setFormat }
}

const usePreviewWindowState = (scope: ResourceScope, resource: Resource, access: string) => {
  const previewWindowLifecycle = JSON.stringify([scope, resourceKey(resource), access])
  const [htmlActiveState, setHtmlActive] = useState<{ key: string; entry: ActiveHtmlPreview | null }>({ key: '', entry: null })
  const htmlActive = htmlActiveState.key === previewWindowLifecycle ? htmlActiveState.entry : null
  const htmlActiveRef = useRef<ActiveHtmlPreview | null>(null)
  const retainHtmlActive = useCallback(
    (entry: ActiveHtmlPreview | null): void => {
      htmlActiveRef.current = entry
      setHtmlActive({ key: previewWindowLifecycle, entry })
    },
    [previewWindowLifecycle],
  )
  useEffect(() => {
    return (): void => {
      const entry = htmlActiveRef.current
      htmlActiveRef.current = null
      if (entry) cancelHtmlPreview(entry)
    }
  }, [previewWindowLifecycle])
  return { htmlActive, retainHtmlActive }
}

const usePreviewRead = (scope: ResourceScope, resource: Resource, access: string, offsets: number[], format: PreviewFormat) => {
  const [result, setResult] = useState<PreviewResult | null>(null)
  const [retry, setRetry] = useState(0)
  const cancelRef = useRef<(() => void) | null>(null)
  const offset = offsets.at(-1) ?? 0
  const query = JSON.stringify([scope, resourceKey(resource), access, retry, offset, format])
  const current = result?.query === query ? result : null
  const content = current && 'content' in current ? current.content : null
  const error = current && 'error' in current ? current.error : ''
  const busy = !content && !error
  useEffect((): (() => void) => {
    const stop = startResourceRead(scope, {
      lifetime: 'preview',
      read: (input) => desktopClient.readResource({ ...input, resource, offset, format }),
      onSuccess: (content) => setResult({ query, content }),
      onError: (error) => setResult({ query, error: resourceFailureMessage(error) }),
    })
    cancelRef.current = stop
    return (): void => {
      stop()
      cancelRef.current = null
    }
  }, [scope, resource, offset, query, format])
  const reload = (): void => setRetry((value) => value + 1)
  const cancel = (): void => {
    cancelRef.current?.()
    setResult({ query, error: '预览已取消，可重新加载。' })
  }
  return { result, content, error, busy, reload, cancel }
}

const usePreviewScroll = (body: RefObject<HTMLDivElement | null>, scope: ResourceScope, resource: Resource, visible: boolean, valid: boolean): void => {
  const restoreScroll = useEffectEvent((): void => {
    const container = body.current?.closest<HTMLElement>('.resource-body')
    if (visible && valid && container) container.scrollTop = useResourceState.getState().views[resourceViewKey(scope, resource)]?.scroll ?? 0
  })
  useLayoutEffect(() => {
    restoreScroll()
  }, [visible, valid])
}

const previewPath = ({ sourcePath, pathResource, content, valid }: { sourcePath?: string | undefined; pathResource: boolean; content: ResourceContent | null; valid: boolean }): string | undefined =>
  sourcePath ?? (pathResource && valid && content && 'path' in content ? content.path : valid && content?.kind === 'workspace-file' ? content.target.path : undefined)

const previewFormats = (content: ResourceContent | null, path: string | undefined): readonly PreviewFormat[] =>
  content?.kind === 'unsupported' || content?.kind === 'image' ? ['auto'] : filePreviewFormats(path ?? (content && 'name' in content ? content.name : ''))

/** Compose retained preview state, bounded resource reads, active window tracking and scroll restoration. */
export const useResourcePreviewController = ({ scope, resource, sourcePath, visible }: { scope: ResourceScope; resource: Resource; sourcePath?: string | undefined; visible: boolean }) => {
  const body = useRef<HTMLDivElement>(null)
  const formatId = useId()
  const access = useResourceAccess(scope.projectId)
  const retained = usePreviewRetained(scope, resource)
  const windowState = usePreviewWindowState(scope, resource, access)
  const read = usePreviewRead(scope, resource, access, retained.offsets, retained.format)
  const valid = !!read.content && (read.content.kind !== 'pdf' || visible)
  usePreviewScroll(body, scope, resource, visible, valid)
  const pathResource = resource.kind === 'presented-file' || resource.kind === 'workspace-file'
  const path = previewPath({ sourcePath, pathResource, content: read.content, valid })
  const formats = previewFormats(read.content, path)
  const selectFormat = (next: PreviewFormat): void => {
    retained.setOffsets([0])
    retained.setFormat(next)
  }
  const reload = (): void => {
    retained.setOffsets([0])
    read.reload()
  }
  return { body, formatId, scope, resource, sourcePath, visible, access, ...retained, ...windowState, ...read, valid, pathResource, path, formats, selectFormat, reload }
}

/** Complete controller state consumed by the resource preview container and sections. */
export type ResourcePreviewController = ReturnType<typeof useResourcePreviewController>
