import { type Resource, type ResourceContent, type ResourceList, type ResourceScope, previewLinkedPath, previewRelativePath } from '@workspace/shared/resources'
import { createContext, useContext, useEffect, useRef, useState, type ComponentProps, type ReactElement } from 'react'
import { startResourceRead } from '../resources/resource-read.ts'
import { desktopClient } from '../../app/clients/sessions.ts'
import { ipcErrorMessage } from '../../app/ipc-error.ts'

import { Button } from '@workspace/ui/components/button'
import { TooltipHint } from '@workspace/ui/composites/tooltip-hint'
import { HistoryRequestContext } from '../conversation/conversation-history-context.ts'
import { useResourceAccess } from '../resources/resource-catalog.ts'
import { loadResourceSession, tryOpenResource } from '../resources/resource-state.ts'
import { MarkdownFileContext } from './markdown-file-context.ts'
import { markdownResource, markdownTarget } from './markdown-target.ts'

type ImageContent = Extract<ResourceContent, { kind: 'image' }>
type MarkdownResult = { key: string; busy: boolean; error: string; content: ImageContent | null }
type MarkdownTarget = NonNullable<ReturnType<typeof markdownTarget>>
const LinkedImageContext = createContext(false)

const releasePendingRead = (cancelRead: { current: (() => void) | null }): void => cancelRead.current?.()

const resolveMarkdownResource = (file: { scope: ResourceScope; path: string } | null, destination: string, catalog: ResourceList, value: string): Resource | null => {
  const path = file ? previewLinkedPath(file.path, destination) : null
  if (!file || !path) return markdownResource(value, catalog)
  const linked = catalog.filter((item) => item.presented?.path.replaceAll('\\', '/') === path)
  return linked.length === 1 ? linked[0]!.resource : null
}

interface MarkdownOpenParams {
  scope: ResourceScope | null
  file: { scope: ResourceScope; path: string } | null
  target: MarkdownTarget | null
  destination: string
  image: boolean
  key: string
  active: { current: string }
  cancelRead: { current: (() => void) | null }
  setResult: (result: MarkdownResult) => void
}

const openMarkdownDestination = async ({ scope, file, target, destination, image, key, active, cancelRead, setResult }: MarkdownOpenParams): Promise<void> => {
  if (!scope || !target || (image && target.kind !== 'resource')) return
  setResult({ key, busy: true, error: '', content: null })
  const fail = (error?: unknown): void => {
    if (active.current === key)
      setResult({
        key,
        busy: false,
        error: target.kind === 'web' ? ipcErrorMessage(error, '网页未能打开，请检查链接与授权后重试。') : ipcErrorMessage(error, '资源未获授权、已失效或无法打开，请检查资源工作区后重试。'),
        content: null,
      })
  }
  try {
    if (target.kind === 'web') {
      await desktopClient.openWebLink({ ...scope, url: target.value })
    } else {
      const catalog = await desktopClient.listResources(scope)
      if (active.current !== key) return
      const resource = resolveMarkdownResource(file, destination, catalog, target.value)
      if (!resource) throw new Error('目标资源不在当前已授权资源列表中，请检查链接或刷新资源目录。')
      if (image) {
        cancelRead.current = startResourceRead(scope, {
          lifetime: 'once',
          read: (input) => desktopClient.readResource({ ...input, resource }),
          onSuccess: (content) => {
            if (content.kind !== 'image') return fail()
            setResult({ key, busy: false, error: '', content })
          },
          onError: fail,
        })
        return
      }
      await loadResourceSession(scope)
      if (active.current !== key) return
      const failure = tryOpenResource(scope, resource)
      if (failure) {
        setResult({ key, busy: false, error: failure.message, content: null })
        return
      }
    }
    if (active.current === key) setResult({ key, busy: false, error: '', content: null })
  } catch (error: unknown) {
    fail(error)
  }
}

/** Bind user-initiated resource reads to live account/access state and discard late replies after invalidation. */
const useMarkdownNavigation = (
  destination: string,
  image: boolean,
): {
  enabled: boolean
  target: MarkdownTarget | null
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
  const [result, setResult] = useState<MarkdownResult | null>(null)
  useEffect((): (() => void) => {
    active.current = key
    return (): void => {
      active.current = ''
      releasePendingRead(cancelRead)
    }
  }, [key])
  /** Resolve authorized identities on activation; the resource panel owns ordinary file reads. */
  const open = (): Promise<void> => {
    if (result?.key === key && result.busy) return Promise.resolve()
    return openMarkdownDestination({ scope, file, target, destination, image, key, active, cancelRead, setResult })
  }
  return {
    enabled: !!scope && !!target && (!image || target.kind === 'resource'),
    target,
    busy: result?.key === key && result.busy,
    error: result?.key === key ? result.error : '',
    content: result?.key === key ? result.content : null,
    open,
  }
}

/** Route web clicks through the main-process policy and local references through authorized resource identities. */
export const MarkdownLink = ({ href: hrefInput, children }: ComponentProps<'a'>): ReactElement => {
  const href = hrefInput === undefined ? '' : hrefInput
  const navigation = useMarkdownNavigation(href, false)
  const content = <LinkedImageContext.Provider value={true}>{children}</LinkedImageContext.Provider>
  return (
    <span className="markdown-navigation">
      {navigation.enabled && navigation.target?.kind === 'web' ? (
        <TooltipHint content={`在系统浏览器打开：${href}`}>
          <a
            href={href}
            className="markdown-link"
            aria-disabled={navigation.busy || undefined}
            onClick={(event): void => {
              event.preventDefault()
              if (!navigation.busy) void navigation.open()
            }}
            onAuxClick={(event): void => {
              event.preventDefault()
              if (event.button === 1 && !navigation.busy) void navigation.open()
            }}
          >
            {content}
          </a>
        </TooltipHint>
      ) : navigation.enabled ? (
        <TooltipHint content={`打开已授权资源：${href}`}>
          <Button
            type="button"
            variant="link"
            className="markdown-link"
            disabled={navigation.busy}
            onClick={(): void => {
              void navigation.open()
            }}
          >
            {content}
          </Button>
        </TooltipHint>
      ) : (
        <TooltipHint content="此链接未获准打开">
          <span>{children}</span>
        </TooltipHint>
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
export const MarkdownImage = ({ src, alt: altInput }: ComponentProps<'img'>): ReactElement => {
  const alt = altInput === undefined ? '' : altInput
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
