/**
 * Module: renderer/workbench/resources/html-preview-lifecycle
 * Responsibility: discover inert HTML dependencies and own the separate preview window's lifecycle epoch.
 * Boundary: authored HTML never mounts here; main creates the isolated no-bridge preview window.
 */
import { type HtmlPreviewAsset, type Resource, type ResourceContent, type ResourceScope, previewLimits, previewRelativePath } from '@workspace/shared/resources'
import { useEffect, useRef, useState } from 'react'
import { ipcErrorMessage } from '../../app/ipc-error.ts'
import { cancelHtmlPreview, previewWindowOpenedMessage, type ActiveHtmlPreview } from './preview-window.ts'
import { desktopClient } from '../../app/clients/resources.ts'

type HtmlContent = Extract<ResourceContent, { kind: 'html' }>

/** Discover only direct dependencies in an inert template; never mount authored nodes in the application DOM. */
const htmlAssets = (source: string, interactive: boolean): HtmlPreviewAsset[] => {
  const template = document.createElement('template')
  template.innerHTML = source
  if (template.content.querySelector('base[href]')) return []
  const seen = new Set<string>()
  const assets: HtmlPreviewAsset[] = []
  template.content.querySelectorAll('script[src],link[href]').forEach((element): void => {
    const script = element.localName === 'script'
    const type = element.getAttribute('type')?.trim().toLowerCase() ?? ''
    if (script && (!interactive || !['', 'text/javascript', 'application/javascript'].includes(type))) return
    if (!script && !(element.getAttribute('rel') ?? '').toLowerCase().split(/\s+/u).includes('stylesheet')) return
    const reference = element.getAttribute(script ? 'src' : 'href') ?? ''
    const path = previewRelativePath(reference)
    if (!path || !(script ? /\.js$/iu : /\.css$/iu).test(path)) return
    const kind = script ? 'script' : 'stylesheet'
    const key = `${kind}:${reference}`
    if (seen.has(key)) return
    if (assets.length >= previewLimits.assets) throw new Error('HTML 直接引用的脚本和样式超过 64 项上限，请切换为源码预览。')
    assets.push({ kind, reference })
    seen.add(key)
  })
  return assets
}

const advanceIfOwned = (epoch: { current: number }, owned: number): void => {
  if (epoch.current === owned) epoch.current++
}

const isReusablePreview = (current: ActiveHtmlPreview | null, identity: string, version: string, interactive: boolean): current is ActiveHtmlPreview & { url: string } =>
  !!current && current.resourceKey === identity && current.version === version && current.interactive === interactive && !!current.url

const reopenExistingPreview = async ({
  current,
  owned,
  epoch,
  cancelActive,
  setMessage,
}: {
  current: ActiveHtmlPreview & { url: string }
  owned: number
  epoch: { current: number }
  cancelActive: (entry: ActiveHtmlPreview | null) => void
  setMessage: (message: string) => void
}): Promise<boolean> => {
  try {
    await desktopClient.openPreviewWindow({ url: current.url })
    if (epoch.current !== owned) return true
    setMessage(previewWindowOpenedMessage)
    return true
  } catch {
    if (epoch.current !== owned) return true
    cancelActive(current)
    return false
  }
}

interface OpenHtmlPreviewParams {
  scope: ResourceScope
  resource: Resource
  content: HtmlContent
  identity: string
  interactive: boolean
  active: { current: ActiveHtmlPreview | null }
  epoch: { current: number }
  lock: { current: boolean }
  onActiveChange?: ((entry: ActiveHtmlPreview | null) => void) | undefined
  cancelActive: (entry: ActiveHtmlPreview | null) => void
  setBusy: (busy: boolean) => void
  setMessage: (message: string) => void
}

const openHtmlPreview = async ({ scope, resource, content, identity, interactive, active, epoch, lock, onActiveChange, cancelActive, setBusy, setMessage }: OpenHtmlPreviewParams): Promise<void> => {
  if (lock.current) return
  lock.current = true
  setBusy(true)
  setMessage('')
  const owned = epoch.current
  const requestScope = scope
  const version = content.version
  try {
    const current = active.current
    if (isReusablePreview(current, identity, version, interactive)) {
      if (await reopenExistingPreview({ current, owned, epoch, cancelActive, setMessage })) return
    } else if (current) cancelActive(current)
    const requestId = crypto.randomUUID()
    const entry: ActiveHtmlPreview = { scope: requestScope, requestId, resourceKey: identity, version, interactive }
    active.current = entry
    onActiveChange?.(entry)
    const { url } = await desktopClient.prepareHtmlPreview({
      ...scope,
      resource,
      requestId,
      version: content.version,
      interactive,
      assets: htmlAssets(content.source, interactive),
    })
    if (epoch.current !== owned) {
      cancelHtmlPreview(entry)
      return
    }
    entry.url = url
    await desktopClient.openPreviewWindow({ url })
    if (epoch.current !== owned) return
    setMessage(previewWindowOpenedMessage)
  } catch (error: unknown) {
    if (epoch.current !== owned) return
    cancelActive(active.current)
    setMessage(ipcErrorMessage(error, '预览未打开：请检查授权、文件版本与资产限额后重试。'))
  } finally {
    lock.current = false
    setBusy(false)
  }
}

interface HtmlPreviewLifecycleOptions {
  scope: ResourceScope
  resource: Resource
  content: HtmlContent
  identity: string
  scopeKey: string
  interactive: boolean
  retainedActive?: ActiveHtmlPreview | null | undefined
  onActiveChange?: ((entry: ActiveHtmlPreview | null) => void) | undefined
}

/** Own the preview window state and cancel it whenever its scope, identity, version or interactivity changes. */
export const useHtmlPreviewLifecycle = ({
  scope,
  resource,
  content,
  identity,
  scopeKey,
  interactive,
  retainedActive,
  onActiveChange,
}: HtmlPreviewLifecycleOptions): { busy: boolean; message: string; open: () => Promise<void> } => {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const active = useRef<ActiveHtmlPreview | null>(retainedActive ?? null)
  const epoch = useRef(0)
  const lock = useRef(false)
  const version = content.version
  const cancelActive = (entry: ActiveHtmlPreview | null): void => {
    if (!entry) return
    if (active.current === entry) {
      active.current = null
      onActiveChange?.(null)
    }
    cancelHtmlPreview(entry)
  }
  useEffect(() => {
    const owned = ++epoch.current
    if (!onActiveChange)
      return (): void => {
        advanceIfOwned(epoch, owned)
        const entry = active.current
        if (!entry) return
        if (active.current === entry) active.current = null
        cancelHtmlPreview(entry)
      }
    const current = active.current
    if (current && (JSON.stringify(current.scope) !== scopeKey || current.resourceKey !== identity || current.version !== version || current.interactive !== interactive)) {
      if (active.current === current) {
        active.current = null
        onActiveChange(null)
      }
      cancelHtmlPreview(current)
    }
    return (): void => {
      advanceIfOwned(epoch, owned)
    }
  }, [scopeKey, identity, version, interactive, onActiveChange])
  return {
    busy,
    message,
    open: (): Promise<void> => openHtmlPreview({ scope, resource, content, identity, interactive, active, epoch, lock, onActiveChange, cancelActive, setBusy, setMessage }),
  }
}
