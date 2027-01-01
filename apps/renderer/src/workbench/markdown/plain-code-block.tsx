/**
 * Module: renderer/workbench/markdown/plain-code-block
 * Responsibility: plain terminal, log and patch text inside the shared CodeBlock without syntax claiming.
 * Boundary: presentation only; callers own source selection and size limits.
 */
import type { ReactElement } from 'react'
import { CodeBlock, CodeBlockContent } from '@workspace/ui/components/code-block'
import { AnsiText } from '../resources/ansi-text.tsx'

/** Plain terminal/log/patch text inside the shared CodeBlock without syntax claiming. */
export const PlainCodeBlock = ({
  text,
  ariaLabel,
  wrap: wrapInput,
  className,
  dataCommandOutput,
  ansi,
}: {
  text: string
  ariaLabel?: string | undefined
  wrap?: boolean | undefined
  className?: string | undefined
  dataCommandOutput?: boolean | undefined
  ansi?: boolean | undefined
}): ReactElement => {
  const wrap = wrapInput === undefined ? true : wrapInput
  return (
    <CodeBlock>
      <CodeBlockContent aria-label={ariaLabel} wrap={wrap} className={className} {...(dataCommandOutput ? { 'data-command-output': '' } : {})}>
        {ansi ? <AnsiText text={text} /> : text}
      </CodeBlockContent>
    </CodeBlock>
  )
}
