/**
 * Module: renderer/workbench/resources/spreadsheet-sheet-state
 * Responsibility: own viewport, selection and merged-cell projection state for the virtualized sheet grid.
 * Boundary: pure coordinate model plus DOM scroll observation; never evaluates formulas or follows links.
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { axis, columnName, visibleAxis, type Axis, type Sheet } from './spreadsheet-geometry'
import { buildDisplayedCells, buildMergeIndex, groupRenderedRows, handleGridKeyDown, type MergeAnchor, type MergeIndex } from './spreadsheet-sheet-model.ts'

interface SheetViewport {
  top: number
  left: number
  height: number
  width: number
}

const frozenExtent = (base: number, axes: Axis[], freeze: number): number => base + axes.filter((item) => item.index < freeze).reduce((sum, item) => sum + item.size, 0)

const projectSheet = (
  sheet: Sheet,
  rows: Axis[],
  columns: Axis[],
  cells: Map<string, Sheet['cells'][number]>,
  merged: MergeIndex,
  requested: { row: number; column: number },
  viewport: SheetViewport,
) => {
  const visibleRows = visibleAxis(rows, sheet.freeze.rows, viewport.top, viewport.height)
  const visibleColumns = visibleAxis(columns, sheet.freeze.columns, viewport.left, viewport.width)
  const selected = merged.covered(requested.row, requested.column) ?? requested
  const active = cells.get(`${selected.row}:${selected.column}`)
  const address = `${columnName(selected.column)}${selected.row + 1}`
  const displayed = buildDisplayedCells(merged, visibleRows, visibleColumns)
  const activeMerge = merged.anchors.get(`${selected.row}:${selected.column}`)
  const activeRow = activeMerge?.row ?? rows.find((row) => row.index === selected.row)
  const activeColumn = activeMerge?.column ?? columns.find((column) => column.index === selected.column)
  if (activeRow && activeColumn) displayed.set(`${selected.row}:${selected.column}`, { row: activeRow, column: activeColumn })
  return {
    visibleRows,
    visibleColumns,
    selected,
    active,
    address,
    activeMerge,
    activeRow,
    activeColumn,
    renderedRows: groupRenderedRows(displayed, merged),
    frozenHeight: frozenExtent(28, rows, sheet.freeze.rows),
    frozenWidth: frozenExtent(48, columns, sheet.freeze.columns),
  }
}

/** Derived projection and handlers consumed by the read-only sheet grid. */
export interface SpreadsheetSheetModel {
  gridId: string
  viewport: { top: number; left: number; height: number; width: number }
  rows: Axis[]
  columns: Axis[]
  cells: Map<string, Sheet['cells'][number]>
  merged: MergeIndex
  selected: { row: number; column: number }
  setSelected: (target: { row: number; column: number }) => void
  focusGrid: () => void
  active: Sheet['cells'][number] | undefined
  address: string
  visibleRows: Axis[]
  visibleColumns: Axis[]
  activeMerge: MergeAnchor | undefined
  activeRow: Axis | undefined
  activeColumn: Axis | undefined
  renderedRows: Map<number, [string, { row: Axis; column: Axis }][]>
  frozenHeight: number
  frozenWidth: number
  onScroll: () => void
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void
}

/** Derive the visible viewport, selected cell and keyboard scroll handlers for one worksheet. */
export const useSpreadsheetSheet = (sheet: Sheet): { model: SpreadsheetSheetModel; scrollRef: RefObject<HTMLDivElement | null> } => {
  const gridId = useId()
  const scrollRef = useRef<HTMLDivElement>(null)
  const scrollFrame = useRef<number | undefined>(undefined)
  const [viewport, setViewport] = useState<SheetViewport>({ top: 0, left: 0, height: 560, width: 800 })
  const rows = useMemo(() => axis(sheet.rows, 28), [sheet.rows])
  const columns = useMemo(() => axis(sheet.columns, 48), [sheet.columns])
  const [requested, setSelected] = useState({ row: rows[0]?.index ?? 0, column: columns[0]?.index ?? 0 })
  const cells = useMemo(() => new Map(sheet.cells.map((cell) => [`${cell.row}:${cell.column}`, cell])), [sheet.cells])
  const merged = useMemo(() => buildMergeIndex({ merges: sheet.merges, rows: sheet.rows, columns: sheet.columns }, rows, columns), [sheet.merges, sheet.rows, sheet.columns, rows, columns])
  useEffect((): (() => void) => {
    const container = scrollRef.current!
    const observer = new ResizeObserver((): void => setViewport((current) => ({ ...current, width: container.clientWidth, height: container.clientHeight })))
    observer.observe(container)
    return (): void => {
      observer.disconnect()
      if (scrollFrame.current !== undefined) cancelAnimationFrame(scrollFrame.current)
    }
  }, [])
  const projection = projectSheet(sheet, rows, columns, cells, merged, requested, viewport)
  const onScroll = (): void => {
    if (scrollFrame.current !== undefined) return
    scrollFrame.current = requestAnimationFrame((): void => {
      scrollFrame.current = undefined
      const container = scrollRef.current!
      setViewport((current) => (current.top === container.scrollTop && current.left === container.scrollLeft ? current : { ...current, top: container.scrollTop, left: container.scrollLeft }))
    })
  }
  const focusGrid = (): void => scrollRef.current?.focus()
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void =>
    handleGridKeyDown({
      event,
      activeMerge: projection.activeMerge,
      selected: projection.selected,
      rows,
      columns,
      activeRow: projection.activeRow,
      activeColumn: projection.activeColumn,
      merged,
      sheet,
      scroll: scrollRef,
      frozenHeight: projection.frozenHeight,
      frozenWidth: projection.frozenWidth,
      setSelected,
    })
  return {
    model: { gridId, viewport, rows, columns, cells, merged, ...projection, setSelected, focusGrid, onScroll, onKeyDown },
    scrollRef,
  }
}
