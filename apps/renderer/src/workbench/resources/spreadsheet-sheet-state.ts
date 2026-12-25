/**
 * Module: renderer/workbench/resources/spreadsheet-sheet-state
 * Responsibility: own viewport, selection and merged-cell projection state for the virtualized sheet grid.
 * Boundary: pure coordinate model plus TanStack virtualizers; never evaluates formulas or follows links.
 */
import { Virtualizer, elementScroll, observeElementOffset, observeElementRect } from '@tanstack/react-virtual'
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { axis, axisBoundary, columnName, type Axis, type Sheet } from './spreadsheet-geometry'
import { buildDisplayedCells, buildMergeIndex, groupRenderedRows, handleGridKeyDown, type MergeAnchor, type MergeIndex } from './spreadsheet-sheet-model.ts'

interface SheetViewport {
  top: number
  left: number
  height: number
  width: number
}

const frozenExtent = (base: number, axes: Axis[], freeze: number): number => {
  const end = axisBoundary(axes, (item) => item.index >= freeze)
  return base + axes.slice(0, end).reduce((sum, item) => sum + item.size, 0)
}

const mergeAxis = (frozen: Axis[], virtual: Axis[], freeze: number): Axis[] => [...frozen, ...virtual.filter((item) => item.index >= freeze)]

const frozenAxis = (values: Axis[], freeze: number, visibleExtent: number): Axis[] => {
  const count = Math.min(
    axisBoundary(values, (value) => value.index >= freeze),
    axisBoundary(values, (value) => value.start >= visibleExtent),
  )
  return values.slice(0, count)
}

const projectSheet = (
  sheet: Sheet,
  rows: Axis[],
  columns: Axis[],
  cells: Map<string, Sheet['cells'][number]>,
  merged: MergeIndex,
  requested: { row: number; column: number },
  visibleRows: Axis[],
  visibleColumns: Axis[],
) => {
  const selected = merged.covered(requested.row, requested.column) ?? requested
  const active = cells.get(`${selected.row}:${selected.column}`)
  const address = `${columnName(selected.column)}${selected.row + 1}`
  const displayed = buildDisplayedCells(merged, visibleRows, visibleColumns)
  const activeMerge = merged.anchors.get(`${selected.row}:${selected.column}`)
  const row = rows[axisBoundary(rows, (item) => item.index >= selected.row)]
  const column = columns[axisBoundary(columns, (item) => item.index >= selected.column)]
  const activeRow = activeMerge?.row ?? (row?.index === selected.row ? row : undefined)
  const activeColumn = activeMerge?.column ?? (column?.index === selected.column ? column : undefined)
  if (activeRow && activeColumn) displayed.set(`${selected.row}:${selected.column}`, { row: activeRow, column: activeColumn })
  return {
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

const useCellVirtualizer = (axes: Axis[], scrollElement: HTMLDivElement | null, paddingStart: number, horizontal: boolean, overscan: number) => {
  const [, rerender] = useState(0)
  const options = {
    count: axes.length,
    getScrollElement: () => scrollElement,
    estimateSize: (index: number) => axes[index]!.size,
    getItemKey: (index: number) => axes[index]!.index,
    paddingStart,
    horizontal,
    overscan,
    initialRect: { width: 800, height: 560 },
    observeElementRect,
    observeElementOffset,
    scrollToFn: elementScroll,
    onChange: () => rerender((value) => value + 1),
  }
  const [instance] = useState(() => new Virtualizer<HTMLDivElement, HTMLDivElement, number>(options))
  instance.setOptions(options)
  useEffect(() => instance._didMount(), [instance])
  useEffect(() => {
    instance._willUpdate()
  }, [instance, scrollElement, axes, paddingStart, horizontal, overscan])
  return instance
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
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void
}

/** Derive the visible viewport, selected cell and keyboard scroll handlers for one worksheet. */
export const useSpreadsheetSheet = (sheet: Sheet): { model: SpreadsheetSheetModel; scrollRef: RefObject<HTMLDivElement | null>; attachScroll: (node: HTMLDivElement | null) => void } => {
  const gridId = useId()
  const scrollRef = useRef<HTMLDivElement>(null)
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const attachScroll = (node: HTMLDivElement | null): void => {
    scrollRef.current = node
    setScrollElement(node)
  }
  const rows = useMemo(() => axis(sheet.rows, 28), [sheet.rows])
  const columns = useMemo(() => axis(sheet.columns, 48), [sheet.columns])
  const [requested, setSelected] = useState({ row: rows[0]?.index ?? 0, column: columns[0]?.index ?? 0 })
  const cells = useMemo(() => new Map(sheet.cells.map((cell) => [`${cell.row}:${cell.column}`, cell])), [sheet.cells])
  const merged = useMemo(() => buildMergeIndex({ merges: sheet.merges, rows: sheet.rows, columns: sheet.columns }, rows, columns), [sheet.merges, sheet.rows, sheet.columns, rows, columns])
  const rowVirtualizer = useCellVirtualizer(rows, scrollElement, 28, false, 6)
  const columnVirtualizer = useCellVirtualizer(columns, scrollElement, 48, true, 4)
  const viewport: SheetViewport = {
    top: rowVirtualizer.scrollOffset ?? 0,
    left: columnVirtualizer.scrollOffset ?? 0,
    height: rowVirtualizer.scrollRect?.height ?? 560,
    width: columnVirtualizer.scrollRect?.width ?? 800,
  }
  const frozenRows = frozenAxis(rows, sheet.freeze.rows, viewport.height)
  const frozenColumns = frozenAxis(columns, sheet.freeze.columns, viewport.width)
  const virtualRows = rowVirtualizer.getVirtualItems().flatMap((item) => (rows[item.index] ? [rows[item.index]!] : []))
  const virtualColumns = columnVirtualizer.getVirtualItems().flatMap((item) => (columns[item.index] ? [columns[item.index]!] : []))
  const visibleRows = mergeAxis(frozenRows, virtualRows, sheet.freeze.rows)
  const visibleColumns = mergeAxis(frozenColumns, virtualColumns, sheet.freeze.columns)
  const projection = projectSheet(sheet, rows, columns, cells, merged, requested, visibleRows, visibleColumns)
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
    model: { gridId, viewport, rows, columns, cells, merged, visibleRows, visibleColumns, ...projection, setSelected, focusGrid, onKeyDown },
    scrollRef,
    attachScroll,
  }
}
