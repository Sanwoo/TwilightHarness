/**
 * Module: renderer/workbench/resources/spreadsheet-sheet-model
 * Responsibility: pure merge indexing, visible cell projection and keyboard navigation helpers for the sheet grid.
 * Boundary: coordinate math only; no DOM ownership, IPC or persisted state.
 */
import type { KeyboardEvent } from 'react'
import { axisBoundary, axisOffsets, type Axis, type Sheet } from './spreadsheet-geometry'

/** Geometry of one merge range anchored at its physical top-left cell. */
export interface MergeAnchor {
  merge: Sheet['merges'][number]
  row?: Axis | undefined
  column?: Axis | undefined
  height: number
  width: number
}

/** Merge anchor geometry plus coverage lookup for physical row/column coordinates. */
export interface MergeIndex {
  anchors: Map<string, MergeAnchor>
  covered: (row: number, column: number) => Sheet['merges'][number] | undefined
}

/** Index merged ranges by anchor and row so both rendering and navigation share one coverage lookup. */
export const buildMergeIndex = (sheet: Pick<Sheet, 'merges' | 'rows' | 'columns'>, rows: Axis[], columns: Axis[]): MergeIndex => {
  const anchors = new Map<string, MergeAnchor>()
  const rowOffsets = axisOffsets(sheet.rows)
  const columnOffsets = axisOffsets(sheet.columns)
  const rowMerges = new Map<number, Sheet['merges']>()
  sheet.merges.forEach((merge): void => {
    const row = rows[axisBoundary(rows, (value) => value.index >= merge.row)]
    const column = columns[axisBoundary(columns, (value) => value.index >= merge.column)]
    anchors.set(`${merge.row}:${merge.column}`, {
      merge,
      row: row && row.index < merge.row + merge.rows ? row : undefined,
      column: column && column.index < merge.column + merge.columns ? column : undefined,
      height: rowOffsets[Math.min(merge.row + merge.rows, sheet.rows.length)]! - rowOffsets[merge.row]!,
      width: columnOffsets[Math.min(merge.column + merge.columns, sheet.columns.length)]! - columnOffsets[merge.column]!,
    })
    for (let row = 0; row < merge.rows; row++) {
      const index = merge.row + row
      const spans = rowMerges.get(index)
      if (spans) spans.push(merge)
      else rowMerges.set(index, [merge])
    }
  })
  rowMerges.forEach((spans) => spans.sort((a, b) => a.column - b.column))
  const covered = (row: number, column: number): Sheet['merges'][number] | undefined => {
    const spans = rowMerges.get(row)
    if (!spans) return
    const span = spans[axisBoundary(spans, (item) => item.column > column) - 1]
    return span && column < span.column + span.columns && (row !== span.row || column !== span.column) ? span : undefined
  }
  return { anchors, covered }
}

/** Project visible physical cells while preserving the first visible position of an offscreen merge anchor. */
export const buildDisplayedCells = (merged: MergeIndex, visibleRows: Axis[], visibleColumns: Axis[]): Map<string, { row: Axis; column: Axis }> => {
  const displayed = new Map<string, { row: Axis; column: Axis }>()
  visibleRows.forEach((row) => {
    visibleColumns.forEach((column) => {
      const covered = merged.covered(row.index, column.index)
      if (!covered) {
        displayed.set(`${row.index}:${column.index}`, { row, column })
        return
      }
      // A merge anchored on a hidden or offscreen cell still occupies its first visible position.
      const key = `${covered.row}:${covered.column}`
      const anchor = merged.anchors.get(key)
      if (anchor?.row && anchor.column) displayed.set(key, { row: anchor.row, column: anchor.column })
    })
  })
  return displayed
}

/** Group displayed cells by their physical row for row-header rendering. */
export const groupRenderedRows = (displayed: Map<string, { row: Axis; column: Axis }>, merged: MergeIndex): Map<number, [string, { row: Axis; column: Axis }][]> => {
  const renderedRows = new Map<number, [string, { row: Axis; column: Axis }][]>()
  displayed.forEach((position, key) => {
    const row = merged.anchors.get(key)?.merge.row ?? position.row.index
    const entries = renderedRows.get(row)
    if (entries) entries.push([key, position])
    else renderedRows.set(row, [[key, position]])
  })
  return renderedRows
}

const targetAxes = (
  event: KeyboardEvent<HTMLDivElement>,
  selected: { row: number; column: number },
  activeMerge: MergeAnchor | undefined,
  rows: Axis[],
  columns: Axis[],
  activeRow: Axis | undefined,
  activeColumn: Axis | undefined,
): { row: Axis; column: Axis } | undefined => {
  const merge = activeMerge?.merge
  const nextRow = event.key === 'ArrowDown' ? selected.row + (merge?.rows ?? 1) : event.key === 'ArrowUp' ? selected.row - 1 : selected.row
  const nextColumn = event.key === 'ArrowRight' ? selected.column + (merge?.columns ?? 1) : event.key === 'ArrowLeft' ? selected.column - 1 : selected.column
  const r = event.key === 'ArrowUp' ? axisBoundary(rows, (row) => row.index > nextRow) - 1 : axisBoundary(rows, (row) => row.index >= nextRow)
  const c = event.key === 'ArrowLeft' ? axisBoundary(columns, (column) => column.index > nextColumn) - 1 : axisBoundary(columns, (column) => column.index >= nextColumn)
  const targetRow = event.key === 'ArrowLeft' || event.key === 'ArrowRight' ? activeRow : rows[r]
  const targetColumn = event.key === 'ArrowUp' || event.key === 'ArrowDown' ? activeColumn : columns[c]
  return targetRow && targetColumn ? { row: targetRow, column: targetColumn } : undefined
}

const scrollRowIntoView = (container: HTMLDivElement, row: Axis, freeze: number, frozenHeight: number): void => {
  if (row.index < freeze) return
  if (row.start < container.scrollTop + frozenHeight) container.scrollTop = row.start - frozenHeight
  else if (row.start + row.size > container.scrollTop + container.clientHeight) container.scrollTop = row.start + row.size - container.clientHeight
}

const scrollColumnIntoView = (container: HTMLDivElement, column: Axis, freeze: number, frozenWidth: number): void => {
  if (column.index < freeze) return
  if (column.start < container.scrollLeft + frozenWidth) container.scrollLeft = column.start - frozenWidth
  else if (column.start + column.size > container.scrollLeft + container.clientWidth) container.scrollLeft = column.start + column.size - container.clientWidth
}

const arrowKeys = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])

/** Handle arrow-key grid navigation, merged-cell stepping and frozen-heading scroll compensation. */
export const handleGridKeyDown = ({
  event,
  activeMerge,
  selected,
  rows,
  columns,
  activeRow,
  activeColumn,
  merged,
  sheet,
  scroll,
  frozenHeight,
  frozenWidth,
  setSelected,
}: {
  event: KeyboardEvent<HTMLDivElement>
  activeMerge: MergeAnchor | undefined
  selected: { row: number; column: number }
  rows: Axis[]
  columns: Axis[]
  activeRow: Axis | undefined
  activeColumn: Axis | undefined
  merged: MergeIndex
  sheet: Sheet
  scroll: { current: HTMLDivElement | null }
  frozenHeight: number
  frozenWidth: number
  setSelected: (target: { row: number; column: number }) => void
}): void => {
  if (!arrowKeys.has(event.key)) return
  event.preventDefault()
  const target = targetAxes(event, selected, activeMerge, rows, columns, activeRow, activeColumn)
  if (!target) return
  const next = merged.covered(target.row.index, target.column.index) ?? { row: target.row.index, column: target.column.index }
  setSelected(next)
  const region = merged.anchors.get(`${next.row}:${next.column}`)
  const row = region?.row ?? target.row
  const column = region?.column ?? target.column
  const container = scroll.current!
  scrollRowIntoView(container, row, sheet.freeze.rows, frozenHeight)
  scrollColumnIntoView(container, column, sheet.freeze.columns, frozenWidth)
}
