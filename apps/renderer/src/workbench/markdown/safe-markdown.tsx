import { createContext, useContext, useDeferredValue, type ComponentProps, type ReactElement } from 'react'
import Markdown, { type Components, type ExtraProps } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import type { Element } from 'hast'
import { MarkdownCode } from './code-block-view.tsx'
import { MarkdownMath } from './markdown-math.tsx'
import { MarkdownLink, MarkdownImage } from './markdown-navigation.tsx'
import { markdownTarget } from './markdown-target.ts'
import { previewRelativePath } from '@workspace/shared/resources'
import { MarkdownFileContext } from './markdown-file-context.ts'

const StreamingContext = createContext(false)
const plugins = [remarkGfm, remarkMath]

/** Read the parser's code value, removing only the newline added by mdast-to-hast (never trim user whitespace). */
const nodeText = (node: ExtraProps['node']): string => node?.children.map((child): string => (child.type === 'text' ? child.value : '')).join('') ?? ''
const codeSource = (node: ExtraProps['node']): string => {
  const text = nodeText(node)
  return text.endsWith('\n') ? text.slice(0, -1) : text
}

/** Keep block component identities independent of stream increments and durable metadata. */
const MarkdownPre = ({ node }: ExtraProps): ReactElement => {
  const pending = useContext(StreamingContext)
  const code = node?.children.find((child): child is Element => child.type === 'element' && child.tagName === 'code')
  const classes = code?.properties.className
  const language = Array.isArray(classes) ? String(classes.find((name): boolean => String(name).startsWith('language-')) ?? '').slice(9) : ''
  const source = codeSource(code)
  return Array.isArray(classes) && classes.includes('math-display') ? (
    <MarkdownMath source={source} display pending={pending} />
  ) : (
    <MarkdownCode source={source} language={language} pending={pending} />
  )
}

/** Inline code and inline TeX share the parser's vocabulary, without interpreting arbitrary HTML. */
const MarkdownInlineCode = ({ node, className, children }: ComponentProps<'code'> & ExtraProps): ReactElement => {
  const pending = useContext(StreamingContext)
  const source = nodeText(node)
  return className?.split(' ').includes('math-inline') ? <MarkdownMath source={source} display={false} pending={pending} /> : <code>{children}</code>
}

const components: Components = {
  pre: MarkdownPre,
  code: MarkdownInlineCode,
  a: MarkdownLink,
  img: MarkdownImage,
  /** Give wide tables a keyboard-scrollable local viewport instead of expanding the message column. */
  table: ({ children }): ReactElement => (
    <div className="markdown-table" role="region" aria-label="表格（可横向滚动）" tabIndex={0}>
      <table>{children}</table>
    </div>
  ),
}

/** Render the entire supplied document using maintained grammars; all truncation belongs to the authorized reading layer. */
const MarkdownDocument = ({ text }: { text: string }): ReactElement => {
  const file = useContext(MarkdownFileContext)
  return (
    <div className="markdown-preview">
      <Markdown skipHtml remarkPlugins={plugins} components={components} urlTransform={(value): string => (markdownTarget(value) || (file && previewRelativePath(value)) ? value : '')}>
        {text}
      </Markdown>
    </div>
  )
}

/** Stream parsing yields to input; durable and interrupted messages always publish their final text immediately. */
export const SafeMarkdown = ({ text, pending: pendingInput }: { text: string; pending?: boolean }): ReactElement => {
  const pending = pendingInput === undefined ? false : pendingInput
  const deferred = useDeferredValue(text)
  return (
    <StreamingContext.Provider value={pending}>
      <MarkdownDocument text={pending ? deferred : text} />
    </StreamingContext.Provider>
  )
}
