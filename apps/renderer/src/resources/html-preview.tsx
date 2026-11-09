import { useEffect, useId, useRef, useState, type ReactElement } from 'react'
import { previewLimits, previewRelativePath, type HtmlPreviewAsset, type Resource, type ResourceScope, type ResourceContent } from '@workspace/contracts'
import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { resourceFailureMessage } from './resource-state.ts'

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

/** Main publishes a CSP response at a fresh origin; sandbox never includes allow-same-origin. */
export const HtmlPreview = ({ scope, resource, content, onSource }: { scope: ResourceScope; resource: Resource; content: HtmlContent; onSource: () => void }): ReactElement => {
  const interactiveId = useId()
  const [interactive, setInteractive] = useState(false)
  const [result, setResult] = useState({ key: '', url: '', error: '' })
  const cancel = useRef<(() => void) | null>(null)
  const key = JSON.stringify([scope, resource, content.version, interactive])
  useEffect((): (() => void) => {
    let active = true
    const requestId = crypto.randomUUID()
    const stop = (): void => {
      active = false
      void window.harness!.cancelResourceRead({ ...scope, requestId }).catch((): void => {})
    }
    cancel.current = stop
    void (async (): Promise<void> => {
      try {
        const assets = htmlAssets(content.source, interactive)
        const preview = await window.harness!.prepareHtmlPreview({ ...scope, resource, requestId, version: content.version, interactive, assets })
        if (active) setResult({ key, url: preview.url, error: '' })
        else stop()
      } catch (error) {
        if (active) setResult({ key, url: '', error: resourceFailureMessage(error) })
      }
    })()
    return stop
  }, [scope, resource, content, key, interactive])
  const current = result.key === key
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label htmlFor={interactiveId} className="flex items-center gap-2">
          <Checkbox id={interactiveId} checked={interactive} onCheckedChange={(checked): void => setInteractive(checked === true)} />
          Coding Tools：允许交互预览
        </label>
        <Button size="sm" variant="ghost" onClick={onSource}>
          查看源码
        </Button>
        {!current ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={(): void => {
              cancel.current?.()
              setResult({ key, url: '', error: '预览已取消，可重新加载。' })
            }}
          >
            取消预览
          </Button>
        ) : null}
      </div>
      {current && result.error ? (
        <p role="alert">{result.error}</p>
      ) : !current ? (
        <p role="status">正在渲染文档…</p>
      ) : (
        <iframe
          key={result.url}
          title={`HTML 预览：${content.name}`}
          className="h-[70vh] w-full rounded border bg-white"
          src={result.url}
          sandbox={interactive ? 'allow-scripts' : ''}
          referrerPolicy="no-referrer"
        />
      )}
    </div>
  )
}
