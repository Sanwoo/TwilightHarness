import type { HtmlPreviewAsset, Resource, ResourceContent, ResourceScope } from '@workspace/shared'
import { previewLimits, previewRelativePath, resourceKey } from '@workspace/shared/resources'
import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { useEffect, useId, useRef, useState, type ReactElement } from 'react'
import { ipcErrorMessage } from '../../app/ipc-error.ts'
import { cancelHtmlPreview, previewWindowOpenedMessage, type ActiveHtmlPreview } from './preview-window.ts'
import { PreviewWindowButton, PreviewWindowStatus } from './preview-window.tsx'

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
    if (assets.length >= previewLimits.assets) throw new Error('HTML 直接资产超过 64 项上限，可切换查看源码。')
    assets.push({ kind, reference })
    seen.add(key)
  })
  return assets
}

interface HtmlPreviewProps {
  scope: ResourceScope
  resource: Resource
  content: HtmlContent
  onSource: () => void
  retainedActive?: ActiveHtmlPreview | null
  onActiveChange?: (entry: ActiveHtmlPreview | null) => void
}

/** Authored HTML never mounts inside the privileged workbench document; main opens a separate no-bridge WebContents. */
export const HtmlPreview = ({ scope, resource, content, onSource, retainedActive, onActiveChange }: HtmlPreviewProps): ReactElement => {
  const interactiveId = useId()
  const [interactive, setInteractive] = useState(false)
  const [busy, setBusy] = useState(false)
  const [messageState, setMessageState] = useState<{ lifecycleKey: string; text: string }>({ lifecycleKey: '', text: '' })
  const active = useRef<ActiveHtmlPreview | null>(retainedActive ?? null)
  const epoch = useRef(0)
  const lock = useRef(false)
  const scopeKey = JSON.stringify(scope)
  const identity = resourceKey(resource)
  const version = content.version
  const lifecycleKey = JSON.stringify([scopeKey, identity, version, interactive])
  const message = messageState.lifecycleKey === lifecycleKey ? messageState.text : ''
  const setActive = (entry: ActiveHtmlPreview | null): void => {
    active.current = entry
    onActiveChange?.(entry)
  }
  const cancelActive = (entry: ActiveHtmlPreview | null): void => {
    if (!entry) return
    if (active.current === entry) setActive(null)
    cancelHtmlPreview(entry)
  }
  const releaseLifecycle = (owned: number, cancel: boolean): void => {
    if (epoch.current === owned) epoch.current++
    if (cancel) cancelActive(active.current)
  }
  useEffect(() => {
    const owned = ++epoch.current
    setMessageState((current) => (current.text === '' ? current : { lifecycleKey: '', text: '' })) // eslint-disable-line react-hooks/set-state-in-effect
    if (!onActiveChange) return (): void => releaseLifecycle(owned, true)
    const current = active.current
    if (current && (JSON.stringify(current.scope) !== scopeKey || current.resourceKey !== identity || current.version !== version || current.interactive !== interactive)) cancelActive(current)
    return (): void => releaseLifecycle(owned, false)
  }, [scopeKey, identity, version, interactive]) // eslint-disable-line react-hooks/exhaustive-deps
  const open = async (): Promise<void> => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setMessageState({ lifecycleKey, text: '' })
    const owned = epoch.current
    const requestScope = scope
    try {
      const current = active.current
      if (current && current.resourceKey === identity && current.version === version && current.interactive === interactive && current.url) {
        try {
          await window.harness!.openPreviewWindow({ url: current.url })
          if (epoch.current !== owned) return
          setMessageState({ lifecycleKey, text: previewWindowOpenedMessage })
          return
        } catch {
          if (epoch.current !== owned) return
          cancelActive(current)
        }
      } else if (current) cancelActive(current)
      const requestId = crypto.randomUUID()
      const entry: ActiveHtmlPreview = { scope: requestScope, requestId, resourceKey: identity, version, interactive }
      setActive(entry)
      const { url } = await window.harness!.prepareHtmlPreview({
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
      await window.harness!.openPreviewWindow({ url })
      if (epoch.current !== owned) return
      setMessageState({ lifecycleKey, text: previewWindowOpenedMessage })
    } catch (error: unknown) {
      if (epoch.current !== owned) return
      cancelActive(active.current)
      setMessageState({ lifecycleKey, text: ipcErrorMessage(error, '预览未打开：请检查授权、文件版本与资产限额后重试。') })
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label htmlFor={interactiveId} className="flex min-w-0 items-center gap-2">
          <Checkbox id={interactiveId} checked={interactive} disabled={busy} onCheckedChange={(checked): void => setInteractive(checked === true)} />
          Coding Tools：允许交互预览
        </label>
        <PreviewWindowButton busy={busy} onOpen={(): void => void open()} />
        <Button size="sm" variant="ghost" disabled={busy} onClick={onSource}>
          查看源码
        </Button>
      </div>
      <PreviewWindowStatus className="text-sm">{message || 'HTML 不在主工作台内渲染；预览将在没有 preload 与 window.harness 桥的独立沙箱窗口中打开。'}</PreviewWindowStatus>
    </div>
  )
}
