/**
 * Module: renderer/workbench/resources/spreadsheet-geometry
 * Responsibility: pure axis, coordinate, column-name and cell-style helpers for spreadsheet preview.
 * Boundary: no DOM, IPC or state.
 */
import type { PreviewCellStyle, SpreadsheetPreview } from '@workspace/shared/resources'
import type { CSSProperties } from 'react'

/** Pure axis, coordinate and style helpers for the read-only spreadsheet preview. */
export type Sheet = SpreadsheetPreview['sheets'][number]

export interface Axis {
  index: number
  start: number
  size: number
}

export const axis = (dimensions: Sheet['rows'], heading: number): Axis[] => {
  let position = heading
  return dimensions.flatMap((item, index): Axis[] => {
    if (item.hidden || item.size === 0) return []
    const current = { index, start: position, size: item.size }
    position += item.size
    return [current]
  })
}

/** Locate the first matching coordinate in a sorted axis, including hidden-row gaps. */
export const axisBoundary = <T>(values: readonly T[], matches: (value: T) => boolean): number => {
  let low = 0
  let high = values.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (matches(values[middle]!)) high = middle
    else low = middle + 1
  }
  return low
}

export const visibleAxis = (values: Axis[], freeze: number, start: number, size: number): Axis[] => {
  const frozen = axisBoundary(values, (value) => value.index >= freeze)
  const from = Math.max(
    frozen,
    axisBoundary(values, (value) => value.start + value.size >= start - 100),
  )
  const to = axisBoundary(values, (value) => value.start > start + size + 100)
  return [
    ...values.slice(
      0,
      Math.min(
        frozen,
        axisBoundary(values, (value) => value.start >= size),
      ),
    ),
    ...values.slice(from, to),
  ]
}

export const axisOffsets = (dimensions: Sheet['rows']): number[] => {
  const result = [0]
  dimensions.forEach((value) => result.push(result[result.length - 1]! + (value.hidden ? 0 : value.size)))
  return result
}

export const columnName = (column: number): string => {
  let name = ''
  for (let next = column + 1; next > 0; next = Math.floor((next - 1) / 26)) name = String.fromCharCode(65 + ((next - 1) % 26)) + name
  return name
}

export const fontStyle = (font: PreviewCellStyle['font']): CSSProperties => ({
  fontFamily: font.family,
  fontSize: `${(font.size * 4) / 3}px`,
  color: font.color,
  fontWeight: font.bold ? 'bold' : 'normal',
  fontStyle: font.italic ? 'italic' : 'normal',
  textDecoration: [font.underline ? 'underline' : '', font.strike ? 'line-through' : ''].join(' '),
})
