'use client'

import { Check, Copy } from 'lucide-react'
import { useEffect, useRef, useState, type ComponentProps } from 'react'
import { cn } from '@workspace/ui/lib/utils'
import { Button } from './button'

/** Root surface for code, logs and patch output; presentation only, no syntax engine embedded. */
function CodeBlock({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="code-block" className={cn('code-block bg-card min-w-0 overflow-hidden rounded-xl border', className)} {...props} />
}

/** Header row holding the language/title and action buttons. */
function CodeBlockHeader({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="code-block-header" className={cn('bg-muted flex min-w-0 flex-wrap items-center gap-2 border-b px-3 py-1', className)} {...props} />
}

/** Muted language or path label inside the code block header. */
function CodeBlockTitle({ className, ...props }: ComponentProps<'span'>) {
  return <span data-slot="code-block-title" className={cn('text-muted-foreground min-w-0 flex-1 font-mono text-xs break-words', className)} {...props} />
}

/** Action cluster aligned inside the code block header. */
function CodeBlockActions({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="code-block-actions" className={cn('flex flex-wrap items-center gap-1', className)} {...props} />
}

/** Scrollable, keyboard-focusable `<pre>` shell that wraps rendered line or token nodes. */
function CodeBlockContent({ className, wrap, lineNumbers, tabIndex = 0, ...props }: ComponentProps<'pre'> & { wrap?: boolean | undefined; lineNumbers?: boolean | undefined }) {
  return (
    <pre
      data-slot="code-block-content"
      data-wrap={wrap ? 'true' : undefined}
      data-line-numbers={lineNumbers ? 'true' : undefined}
      tabIndex={tabIndex}
      className={cn('code-block-content', className)}
      {...props}
    />
  )
}

/** One visual code line; line numbers and diff markers are generated outside copied text. */
function CodeBlockLine({
  className,
  lineNumber,
  highlighted,
  diff,
  children,
  ...props
}: ComponentProps<'span'> & { lineNumber?: number | undefined; highlighted?: boolean | undefined; diff?: 'added' | 'removed' | undefined }) {
  return (
    <span data-slot="code-block-line" data-highlighted={highlighted ? 'true' : undefined} data-diff={diff} className={cn('code-block-line', className)} {...props}>
      {lineNumber !== undefined ? <span aria-hidden="true" data-slot="code-block-line-number" className="code-block-line-number" data-line-number={lineNumber} /> : null}
      {diff ? (
        <span aria-hidden="true" className="code-block-line-marker" data-diff={diff}>
          {diff === 'added' ? '+' : '−'}
        </span>
      ) : null}
      <span data-slot="code-block-line-content" className="code-block-line-content">
        {children}
      </span>
    </span>
  )
}

/** Footer for truncation notes, fallback hints and long-code notices. */
function CodeBlockFooter({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="code-block-footer" className={cn('text-muted-foreground border-t px-3 py-2 text-xs', className)} {...props} />
}

interface CodeBlockCopyButtonProps extends Omit<ComponentProps<typeof Button>, 'onClick' | 'children' | 'asChild' | 'onCopy'> {
  text: string
  onCopy?: ((text: string) => Promise<void> | void) | undefined
  label?: string | undefined
}

/** Copy the supplied source text (never line chrome) and announce success or a recoverable failure. */
function CodeBlockCopyButton({ text, onCopy, label = '复制代码', className, disabled, ...props }: CodeBlockCopyButtonProps) {
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)
  const lifetime = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    (): (() => void) => (): void => {
      lifetime.current++
      clearTimeout(timer.current)
    },
    [],
  )
  const copy = (): void => {
    const owned = lifetime.current
    clearTimeout(timer.current)
    setBusy(true)
    setFeedback('')
    void Promise.resolve()
      .then(() => (onCopy ? onCopy(text) : navigator.clipboard.writeText(text)))
      .then(
        () => {
          if (owned !== lifetime.current) return
          setFeedback('已复制')
          timer.current = setTimeout((): void => setFeedback(''), 1800)
          setBusy(false)
        },
        () => {
          if (owned !== lifetime.current) return
          setFeedback('复制失败，请选中文本复制')
          setBusy(false)
        },
      )
  }
  return (
    <span data-slot="code-block-copy-button" className="inline-flex min-w-0 items-center gap-1">
      <Button type="button" variant="ghost" size="xs" aria-label={label} disabled={disabled || busy} className={cn('code-block-copy-button', className)} onClick={copy} {...props}>
        {feedback === '已复制' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        <span>{feedback === '已复制' ? '已复制' : '复制'}</span>
      </Button>
      <span role="status" className={feedback === '复制失败，请选中文本复制' ? 'text-destructive text-xs' : 'sr-only'}>
        {feedback}
      </span>
    </span>
  )
}

export { CodeBlock, CodeBlockHeader, CodeBlockTitle, CodeBlockActions, CodeBlockContent, CodeBlockLine, CodeBlockCopyButton, CodeBlockFooter }
export type { CodeBlockCopyButtonProps }
