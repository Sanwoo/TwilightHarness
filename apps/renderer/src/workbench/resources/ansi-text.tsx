/**
 * Module: renderer/workbench/resources/ansi-text
 * Responsibility: render safe ANSI text segments as React spans with bounded CSS-variable styling.
 * Boundary: no HTML injection or hyperlinks; parsing and control-sequence stripping live in ansi-parse.
 */
import { useMemo, type CSSProperties, type ReactElement } from 'react'
import { parseAnsi, type AnsiStyle } from './ansi-parse.ts'

const colorNames = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const

const colorVariable = (index: number): string | undefined => {
  if (index < 0 || index > 15) return undefined
  const base = colorNames[index % 8]
  return index < 8 ? `var(--ansi-${base})` : `var(--ansi-bright-${base})`
}

const segmentStyle = (style: AnsiStyle): CSSProperties | undefined => {
  const properties: CSSProperties = {}
  const foreground = style.foreground !== undefined ? colorVariable(style.foreground) : undefined
  const background = style.background !== undefined ? colorVariable(style.background) : undefined
  if (foreground) properties.color = foreground
  if (background) properties.backgroundColor = background
  if (style.bold) properties.fontWeight = 700
  if (style.dim) properties.opacity = 0.7
  if (style.italic) properties.fontStyle = 'italic'
  if (style.underline) properties.textDecoration = 'underline'
  return Object.keys(properties).length ? properties : undefined
}

/** Render parsed terminal output without injecting HTML or hyperlinks. */
export const AnsiText = ({ text }: { text: string }): ReactElement => {
  const segments = useMemo(() => parseAnsi(text), [text])
  return (
    <>
      {segments.map((segment, index): ReactElement => {
        const style = segmentStyle(segment.style)
        return style ? (
          <span key={index} style={style}>
            {segment.text}
          </span>
        ) : (
          <span key={index}>{segment.text}</span>
        )
      })}
    </>
  )
}
