import { Fragment, memo, useEffect, useMemo, useState, useRef, type ReactElement, type ReactNode } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'
import { toJsxRuntime } from 'hast-util-to-jsx-runtime'
import { WrapText } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'
import { MessageCopy } from '../conversation/message-copy.tsx'

type HighlightEngine = { highlighter: ReturnType<(typeof import('lowlight'))['createLowlight']>; render: typeof toJsxRuntime }
let enginePromise: Promise<HighlightEngine> | undefined
const loadEngine = (): Promise<HighlightEngine> => (enginePromise ??= import('lowlight').then((syntax) => ({ highlighter: syntax.createLowlight(syntax.common), render: toJsxRuntime })))
const visibleBlocks = new Map<Element, () => void>()
let viewportObserver: IntersectionObserver | undefined
const observeCode = (element: Element, visible: () => void): (() => void) => {
  viewportObserver ??= new IntersectionObserver((entries) => {
    entries
      .filter((entry) => entry.isIntersecting)
      .forEach((entry) => {
        visibleBlocks.get(entry.target)?.()
        viewportObserver?.unobserve(entry.target)
        visibleBlocks.delete(entry.target)
      })
  })
  visibleBlocks.set(element, visible)
  viewportObserver.observe(element)
  return (): void => {
    viewportObserver?.unobserve(element)
    visibleBlocks.delete(element)
    if (!visibleBlocks.size) {
      viewportObserver?.disconnect()
      viewportObserver = undefined
    }
  }
}
const highlightLimit = 32000

/** Highlight known grammars only; unknown/large code stays complete plain text with bounded tokenization work. */
const highlight = (source: string, language: string, engine: HighlightEngine | null): ReactNode => {
  if (!engine) return source
  const { highlighter, render } = engine
  if (source.length > highlightLimit || !highlighter.registered(language)) return source
  try {
    return render(highlighter.highlight(language, source), { Fragment, jsx, jsxs })
  } catch {
    return source
  }
}

/** Preserve source, scroll position, wrap and clipboard feedback while later Markdown blocks stream. */
export const MarkdownCode = memo(({ source, language, pending = false }: { source: string; language: string; pending?: boolean }): ReactElement => {
  const root = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const [wrap, setWrap] = useState(false)
  const [failed, setFailed] = useState(false)
  const [engine, setEngine] = useState<HighlightEngine | null>(null)
  const failedLength = useRef<number | null>(null)
  const sourceLength = useRef(source.length)
  const retry = useRef<(() => void) | null>(null)
  const needsEngine = !pending && visible && !!language && source.length <= highlightLimit
  useEffect(() => {
    if (root.current) return observeCode(root.current, () => setVisible(true))
  }, [])
  useEffect(() => {
    sourceLength.current = source.length
  }, [source.length])
  useEffect(() => {
    if (!needsEngine) return
    let active = true
    const load = (): void => {
      failedLength.current = null
      void loadEngine().then(
        (value) => {
          if (active) {
            setEngine(value)
            setFailed(false)
          }
        },
        () => {
          enginePromise = undefined
          if (active) {
            failedLength.current = sourceLength.current
            setFailed(true)
          }
        },
      )
    }
    retry.current = load
    load()
    return () => {
      active = false
      retry.current = null
    }
  }, [language, needsEngine])
  useEffect(() => {
    if (needsEngine && failedLength.current !== null && failedLength.current !== source.length) retry.current?.()
  }, [needsEngine, source.length])
  const body = useMemo((): ReactNode => (pending ? source : highlight(source, language.toLowerCase(), engine)), [source, language, engine, pending])
  return (
    <div ref={root} className="markdown-code" data-code-wrap={wrap}>
      <div className="markdown-code-toolbar">
        <span className="markdown-code-language">{language || 'text'}</span>
        <Button type="button" variant="ghost" size="sm" aria-label="代码自动换行" aria-pressed={wrap} onClick={(): void => setWrap(!wrap)}>
          <WrapText data-icon="inline-start" />
          换行
        </Button>
        <MessageCopy text={source} code />
      </div>
      {failed ? <small role="status">代码高亮加载失败，已保留源码。</small> : null}
      {source.length > highlightLimit ? <small className="conversation-note">长代码以纯文本显示，内容完整保留。</small> : null}
      <pre tabIndex={0} aria-label={`${language || 'text'} 代码`}>
        <code>{body}</code>
      </pre>
    </div>
  )
})
