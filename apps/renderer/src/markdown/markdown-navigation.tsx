import { createContext, useContext, useEffect, useRef, useState, type ComponentProps, type ReactElement } from 'react'
import { type ResourceContent, type ResourceScope, previewLinkedPath, previewRelativePath } from '@workspace/contracts'

import { Button } from '@workspace/ui/components/button'
import { HistoryRequestContext } from '../conversation/conversation-history-context.ts'
import { markdownResource, markdownTarget } from './markdown-target.ts'
import { loadResourceSession, openResource, resourceSessionKey, useResourceState } from '../resources/resource-state.ts'
import { useResourceAccess } from '../resources/resource-catalog.ts'
import { MarkdownFileContext } from './markdown-file-context.ts'

type ImageContent = Extract<ResourceContent, { kind: 'image' }>
const LinkedImageContext = createContext(false)

/** Bind user-initiated resource reads to live account/access state and discard late replies after invalidation. */
const useMarkdownNavigation = (
  destination: string,
  image: boolean,
): {
  enabled: boolean
  busy: boolean
  error: string
  content: ImageContent | null
  open: () => Promise<void>
} => {
  const input = useContext(HistoryRequestContext)
  const file = useContext(MarkdownFileContext)
  const scope: ResourceScope | null =
    file?.scope ?? (input ? { scopeId: input.scopeId, generation: input.generation, projectId: input.projectId, conversationId: input.conversationId, taskId: input.taskId } : null)
  const access = useResourceAccess(image ? scope?.projectId : undefined)
  const target = markdownTarget(destination) ?? (file && previewRelativePath(destination) ? { kind: 'resource' as const, value: destination } : null)
  // Images retain bytes and must disappear on authority changes. One-shot link reads reauthorize in main;
  // an unrelated snapshot refresh must not silently cancel the user's click.
  const key = JSON.stringify([scope, file?.path, destination, image, ...(image ? [access] : [])])
  const active = useRef('')
  const cancelRead = useRef<(() => void) | null>(null)
  const [result, setResult] = useState<{ key: string; busy: boolean; error: string; content: ImageContent | null } | null>(null)
  useEffect((): (() => void) => {
    active.current = key
    return (): void => {
      active.current = ''
      cancelRead.current?.()
    }
  }, [key])
  /** Re-read the authorized catalog and payload on each activation; a filename is never passed to a filesystem API. */
  const open = async (): Promise<void> => {
    if (!scope || !target || (image && target.kind !== 'resource') || (result?.key === key && result.busy)) return
    setResult({ key, busy: true, error: '', content: null })
    try {
      if (target.kind === 'web') {
        await window.harness!.openWebLink({ ...scope, url: target.value })
      } else {
        const catalog = await window.harness!.listResources(scope)
        if (active.current !== key) return
        const path = file ? previewLinkedPath(file.path, destination) : null
        const linked = path ? catalog.filter((item) => item.presented?.path.replaceAll('\\', '/') === path) : []
        const resource = file && path ? (linked.length === 1 ? linked[0]!.resource : null) : markdownResource(target.value, catalog)
        if (!resource) throw new Error('Unavailable resource')
        const requestId = crypto.randomUUID()
        const stop = (): void => {
          void window.harness!.cancelResourceRead({ ...scope, requestId }).catch((): void => {})
        }
        cancelRead.current = stop
        const content = await window.harness!.readResource({ ...scope, resource, requestId }).finally((): void => {
          stop()
          if (cancelRead.current === stop) cancelRead.current = null
        })
        if (active.current !== key) return
        if (image) {
          if (content.kind !== 'image') throw new Error('Not an approved image')
          setResult({ key, busy: false, error: '', content })
          return
        }
        await loadResourceSession(scope)
        if (active.current !== key) return
        if (!useResourceState.getState().sessions[resourceSessionKey(scope)]?.ready) throw new Error('Resource workspace unavailable')
        openResource(scope, resource)
      }
      if (active.current === key) setResult({ key, busy: false, error: '', content: null })
    } catch {
      if (active.current === key) setResult({ key, busy: false, error: target.kind === 'web' ? '网页未能打开，请重试。' : '资源未获授权、已失效或无法打开，请检查资源工作区后重试。', content: null })
    }
  }
  return {
    enabled: !!scope && !!target && (!image || target.kind === 'resource'),
    busy: result?.key === key && result.busy,
    error: result?.key === key ? result.error : '',
    content: result?.key === key ? result.content : null,
    open,
  }
}

/** Route web clicks through the main-process policy and local references through authorized resource identities. */
export const MarkdownLink = ({ href = '', children }: ComponentProps<'a'>): ReactElement => {
  const navigation = useMarkdownNavigation(href, false)
  const target = markdownTarget(href)
  return (
    <span className="markdown-navigation">
      {navigation.enabled ? (
        <Button
          type="button"
          variant="link"
          className="markdown-link"
          disabled={navigation.busy}
          title={`${target?.kind === 'web' ? '在系统浏览器打开' : '打开已授权资源'}：${href}`}
          onClick={(): void => {
            void navigation.open()
          }}
        >
          <LinkedImageContext.Provider value={true}>{children}</LinkedImageContext.Provider>
        </Button>
      ) : (
        <span title="此链接未获准打开">{children}</span>
      )}
      {navigation.error ? (
        <span role="status" className="markdown-navigation-error">
          {navigation.error}
        </span>
      ) : null}
    </span>
  )
}

/** Load only an explicitly requested, authorized raster image; remote/data/path image URLs never reach an img element. */
export const MarkdownImage = ({ src, alt = '' }: ComponentProps<'img'>): ReactElement => {
  const linked = useContext(LinkedImageContext)
  const navigation = useMarkdownNavigation(typeof src === 'string' ? src : '', true)
  // A linked image uses its outer navigation action, never nested buttons or two actions per click.
  if (linked) return <span>图片：{alt || '链接'}</span>
  return (
    <span className="markdown-image">
      {navigation.content ? (
        <img src={`data:${navigation.content.mediaType};base64,${navigation.content.data}`} alt={alt || navigation.content.name} />
      ) : navigation.enabled ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={navigation.busy}
          onClick={(): void => {
            void navigation.open()
          }}
        >
          {navigation.busy ? '正在核验图片…' : `加载图片：${alt || '已授权资源'}`}
        </Button>
      ) : (
        <span className="conversation-note">图片未加载：{alt || '仅支持已授权资源'}</span>
      )}
      {navigation.error ? (
        <span role="status" className="markdown-navigation-error">
          {navigation.error}
        </span>
      ) : null}
    </span>
  )
}
