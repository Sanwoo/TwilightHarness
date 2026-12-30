import { useEffect, useState, type ReactElement } from 'react'
let engine: Promise<(typeof import('katex'))['default']> | undefined
const loadEngine = (): Promise<(typeof import('katex'))['default']> => (engine ??= Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(([module]) => module.default))

const renderMath = (katex: (typeof import('katex'))['default'] | null, source: string, display: boolean, pending: boolean): string | null => {
  if (pending || !katex) return null
  try {
    return katex.renderToString(source, { displayMode: display, throwOnError: false, trust: false, strict: 'ignore', maxExpand: 1000, maxSize: 10, output: 'htmlAndMathml' })
  } catch {
    return null
  }
}

/** Render trusted KaTeX output only; unfinished streaming TeX stays literal and cannot request URLs or HTML. */
export const MarkdownMath = ({ source, display, pending }: { source: string; display: boolean; pending: boolean }): ReactElement => {
  const [failed, setFailed] = useState(false)
  const [katex, setKatex] = useState<(typeof import('katex'))['default'] | null>(null)
  useEffect(() => {
    if (pending) return
    let active = true
    void loadEngine().then(
      (value) => {
        if (active) {
          setKatex(value)
          setFailed(false)
        }
      },
      () => {
        engine = undefined
        if (active) setFailed(true)
      },
    )
    return () => {
      active = false
    }
  }, [pending])
  const html = renderMath(katex, source, display, pending)
  return (
    <span className={display ? 'markdown-math markdown-math-display' : 'markdown-math'} tabIndex={0} role="group" aria-label={pending ? '公式（生成中）' : '数学公式'}>
      {failed ? <small role="status">公式渲染加载失败，已保留源码。</small> : null}
      {html === null ? <code>{source}</code> : <span dangerouslySetInnerHTML={{ __html: html }} />}
    </span>
  )
}
