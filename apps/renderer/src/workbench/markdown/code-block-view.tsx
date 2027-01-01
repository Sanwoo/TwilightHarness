/**
 * Module: renderer/workbench/markdown/code-block-view
 * Responsibility: shared CodeBlock presentation with viewport-lazy Shiki highlighting and safe copy/wrap controls.
 * Boundary: Shiki loading and tokenization stay asynchronous; plain source is always the fallback.
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode, type RefObject } from 'react'
import { WrapText } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockFooter, CodeBlockHeader, CodeBlockLine, CodeBlockTitle } from '@workspace/ui/components/code-block'
import { copyCodeText } from './code-copy.ts'
import { highlightCode, highlightLimit, supportsLanguage, type HighlightedLine } from './code-highlighter.ts'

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

export const diffDisplayLineLimit = 1000
export const diffDisplayCharLimit = 64 * 1024

interface DiffDisplayLine {
  content: string
  diff?: 'added' | 'removed' | undefined
}

const hunkHeaderPattern = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u
const diffFileHeaderPattern = /^(?:---|\+\+\+)(?:[ \t]|$)/u
const diffResetPrefixes = ['diff --git ', 'diff --cc ', 'diff --combined '] as const

const classifyDiffLines = (lines: string[]): DiffDisplayLine[] => {
  const classified: DiffDisplayLine[] = []
  let inHunk = false
  let oldRemaining = 0
  let newRemaining = 0
  for (const line of lines) {
    if (diffResetPrefixes.some((prefix) => line.startsWith(prefix))) {
      inHunk = false
      oldRemaining = 0
      newRemaining = 0
      classified.push({ content: line })
      continue
    }
    if (line.startsWith('@@')) {
      const match = hunkHeaderPattern.exec(line)
      if (match) {
        oldRemaining = match[2] === undefined ? 1 : Number.parseInt(match[2], 10)
        newRemaining = match[4] === undefined ? 1 : Number.parseInt(match[4], 10)
        inHunk = oldRemaining > 0 || newRemaining > 0
        classified.push({ content: line })
        continue
      }
    }
    if (inHunk) {
      if (line.startsWith('+')) {
        newRemaining -= 1
        classified.push({ content: line.slice(1), diff: 'added' })
      } else if (line.startsWith('-')) {
        oldRemaining -= 1
        classified.push({ content: line.slice(1), diff: 'removed' })
      } else {
        if (line.startsWith(' ') || line === '') {
          oldRemaining -= 1
          newRemaining -= 1
        }
        classified.push({ content: line })
      }
      if (oldRemaining <= 0 && newRemaining <= 0) inHunk = false
      continue
    }
    if (diffFileHeaderPattern.test(line)) {
      classified.push({ content: line })
    } else if (line.startsWith('+')) {
      classified.push({ content: line.slice(1), diff: 'added' })
    } else if (line.startsWith('-')) {
      classified.push({ content: line.slice(1), diff: 'removed' })
    } else {
      classified.push({ content: line })
    }
  }
  return classified
}

const safePreviewPrefix = (text: string, limit: number): string => {
  let end = limit
  const last = text.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end -= 1
  return text.slice(0, end)
}

const diffPreview = (text: string): { lines: DiffDisplayLine[]; previewText: string; truncated: boolean } => {
  const charTruncated = text.length > diffDisplayCharLimit
  const bounded = charTruncated ? safePreviewPrefix(text, diffDisplayCharLimit) : text
  const rawLines = bounded.split('\n')
  const lineTruncated = rawLines.length > diffDisplayLineLimit
  if (!charTruncated && !lineTruncated) return { lines: classifyDiffLines(rawLines), previewText: text, truncated: false }
  return {
    lines: [],
    previewText: (lineTruncated ? rawLines.slice(0, diffDisplayLineLimit) : rawLines).join('\n'),
    truncated: true,
  }
}

const tokenStyle = (color: string | undefined, fontStyle: number | undefined): CSSProperties | undefined => {
  if (!color && !fontStyle) return undefined
  return {
    ...(color ? { color } : {}),
    ...(fontStyle && fontStyle & 1 ? { fontStyle: 'italic' } : {}),
    ...(fontStyle && fontStyle & 2 ? { fontWeight: 700 } : {}),
    ...(fontStyle && fontStyle & 4 ? { textDecoration: 'underline' } : {}),
  }
}

const lineNumberStyle = (lineNumbers: boolean, lineNumberStart: number, lineCount: number): CSSProperties | undefined =>
  lineNumbers ? ({ '--code-line-number-chars': String(Math.max(3, String(lineNumberStart + lineCount).length)) } as CSSProperties) : undefined

const HighlightedLines = ({ lines, lineNumbers, lineNumberStart }: { lines: HighlightedLine[]; lineNumbers: boolean; lineNumberStart: number }): ReactElement => (
  <code className="code-block-code" style={lineNumberStyle(lineNumbers, lineNumberStart, lines.length)}>
    {lines.map((line, index): ReactElement => (
      <CodeBlockLine key={index} lineNumber={lineNumbers ? lineNumberStart + index + 1 : undefined}>
        {!line.length ? '\u200b' : null}
        {line.map((token, tokenIndex): ReactElement => (
          <span key={tokenIndex} style={tokenStyle(token.color, token.fontStyle)}>
            {token.content}
          </span>
        ))}
      </CodeBlockLine>
    ))}
  </code>
)

const PlainLines = ({ source, lineNumbers, lineNumberStart }: { source: string; lineNumbers: boolean; lineNumberStart: number }): ReactElement => {
  const lines = source.split('\n')
  return (
    <code className="code-block-code" style={lineNumberStyle(lineNumbers, lineNumberStart, lines.length)}>
      {lines.map((line, index): ReactElement => (
        <CodeBlockLine key={index} lineNumber={lineNumbers ? lineNumberStart + index + 1 : undefined}>
          {line || '\u200b'}
        </CodeBlockLine>
      ))}
    </code>
  )
}

interface HighlightedResult {
  key: string
  lines: HighlightedLine[] | null
  failed: boolean
}

const useHighlightedLines = ({
  source,
  language,
  pending,
  highlight,
}: {
  source: string
  language: string
  pending: boolean
  highlight: boolean
}): { root: RefObject<HTMLDivElement | null>; lines: HighlightedLine[] | null; failed: boolean; retry: () => void } => {
  const root = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const [retryKey, setRetryKey] = useState(0)
  const [settled, setSettled] = useState<HighlightedResult>({ key: '', lines: null, failed: false })
  const needsHighlight = !pending && visible && highlight && supportsLanguage(language) && source.length <= highlightLimit
  const key = needsHighlight ? `${retryKey}\n${language}\n${source}` : ''
  useEffect(() => {
    if (root.current) return observeCode(root.current, () => setVisible(true))
  }, [])
  useEffect(() => {
    if (!key) return
    let active = true
    void highlightCode(source, language).then(
      (result) => {
        if (active) setSettled({ key, lines: result, failed: false })
      },
      () => {
        if (active) setSettled({ key, lines: null, failed: true })
      },
    )
    return (): void => {
      active = false
    }
  }, [key, source, language])
  const current = settled.key === key ? settled : { key, lines: null, failed: false }
  const retry = (): void => setRetryKey((value): number => value + 1)
  return { root, lines: current.lines, failed: current.failed, retry }
}

const HighlightedCodeHeader = ({
  language,
  wrapable,
  copyable,
  source,
  wrap,
  onToggleWrap,
  onCopy,
}: {
  language: string
  wrapable: boolean
  copyable: boolean
  source: string
  wrap: boolean
  onToggleWrap: () => void
  onCopy: ((text: string) => Promise<void> | void) | undefined
}): ReactElement => (
  <CodeBlockHeader>
    <CodeBlockTitle>{language || 'text'}</CodeBlockTitle>
    <CodeBlockActions>
      {wrapable ? (
        <Button type="button" variant="ghost" size="sm" aria-label="代码自动换行" aria-pressed={wrap} onClick={onToggleWrap}>
          <WrapText data-icon="inline-start" />
          换行
        </Button>
      ) : null}
      {copyable ? <CodeBlockCopyButton text={source} onCopy={onCopy ?? copyCodeText} /> : null}
    </CodeBlockActions>
  </CodeBlockHeader>
)

interface HighlightedCodeBlockProps {
  source: string
  language?: string | undefined
  pending?: boolean | undefined
  ariaLabel?: string | undefined
  lineNumbers?: boolean | undefined
  lineNumberStart?: number | undefined
  wrapable?: boolean | undefined
  copyable?: boolean | undefined
  showHeader?: boolean | undefined
  highlight?: boolean | undefined
  onCopy?: ((text: string) => Promise<void> | void) | undefined
  footer?: ReactNode
  className?: string | undefined
  contentClassName?: string | undefined
}

const resolveHighlightedCodeOptions = (props: HighlightedCodeBlockProps) => ({
  source: props.source,
  language: props.language ?? '',
  pending: props.pending === true,
  ariaLabel: props.ariaLabel,
  lineNumbers: props.lineNumbers === true,
  lineNumberStart: props.lineNumberStart ?? 0,
  wrapable: props.wrapable !== false,
  copyable: props.copyable !== false,
  showHeader: props.showHeader !== false,
  highlight: props.highlight !== false,
  onCopy: props.onCopy,
  footer: props.footer,
  className: props.className,
  contentClassName: props.contentClassName,
})

const HighlightedCodeFailure = ({ onRetry }: { onRetry: () => void }): ReactElement => (
  <CodeBlockFooter role="status">
    代码高亮加载失败，已保留源码。
    <Button type="button" variant="link" size="sm" onClick={onRetry}>
      重试高亮
    </Button>
  </CodeBlockFooter>
)

/** Render one bounded code source with lazy Shiki tokens and complete plain-text fallback. */
export const HighlightedCodeBlock = (props: HighlightedCodeBlockProps): ReactElement => {
  const options = resolveHighlightedCodeOptions(props)
  const { source, language, pending, ariaLabel, lineNumbers, lineNumberStart, highlight } = options
  const { root, lines, failed, retry } = useHighlightedLines({ source, language, pending, highlight })
  const [wrap, setWrap] = useState(false)
  const longCode = !pending && highlight && supportsLanguage(language) && source.length > highlightLimit
  const body =
    !pending && lines ? (
      <HighlightedLines lines={lines} lineNumbers={lineNumbers} lineNumberStart={lineNumberStart} />
    ) : lineNumbers ? (
      <PlainLines source={source} lineNumbers={lineNumbers} lineNumberStart={lineNumberStart} />
    ) : (
      <code className="code-block-code">{source}</code>
    )
  return (
    <div ref={root} className={options.className} data-code-wrap={wrap} data-code-language={language || 'text'}>
      <CodeBlock>
        {options.showHeader ? (
          <HighlightedCodeHeader
            language={language}
            wrapable={options.wrapable}
            copyable={options.copyable}
            source={source}
            wrap={wrap}
            onToggleWrap={(): void => setWrap(!wrap)}
            onCopy={options.onCopy}
          />
        ) : null}
        {failed ? <HighlightedCodeFailure onRetry={retry} /> : null}
        {longCode ? <CodeBlockFooter>长代码以纯文本显示，内容完整保留。</CodeBlockFooter> : null}
        <CodeBlockContent tabIndex={0} aria-label={ariaLabel ?? `${language || 'text'} 代码`} wrap={wrap} lineNumbers={lineNumbers} className={options.contentClassName}>
          {body}
        </CodeBlockContent>
        {options.footer}
      </CodeBlock>
    </div>
  )
}

/** Markdown fenced code reuses the shared block; streaming text stays one plain node until fencing settles. */
export const MarkdownCode = ({ source, language, pending: pendingInput }: { source: string; language: string; pending?: boolean }): ReactElement => {
  const pending = pendingInput === undefined ? false : pendingInput
  return (
    <div className="markdown-code-block">
      <HighlightedCodeBlock source={source} language={language} pending={pending} onCopy={copyCodeText} className="markdown-code" />
    </div>
  )
}

export { PlainCodeBlock } from './plain-code-block.tsx'

/** Unified-diff display where visual +/- markers stay out of copied source and line text. */
export const DiffCodeBlock = ({ text, ariaLabel, className }: { text: string; ariaLabel?: string | undefined; className?: string | undefined }): ReactElement => {
  const preview = diffPreview(text)
  return (
    <CodeBlock>
      <CodeBlockHeader>
        <CodeBlockTitle>diff</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton text={text} onCopy={copyCodeText} />
        </CodeBlockActions>
      </CodeBlockHeader>
      {preview.truncated ? <CodeBlockFooter>Diff 过大，仅显示开头预览；复制仍保留完整补丁。</CodeBlockFooter> : null}
      <CodeBlockContent aria-label={ariaLabel} wrap={false} className={className}>
        <code className="code-block-code">
          {preview.truncated
            ? preview.previewText
            : preview.lines.map((line, index): ReactElement => (
                <CodeBlockLine key={index} diff={line.diff}>
                  {line.content || '\u200b'}
                </CodeBlockLine>
              ))}
        </code>
      </CodeBlockContent>
    </CodeBlock>
  )
}
