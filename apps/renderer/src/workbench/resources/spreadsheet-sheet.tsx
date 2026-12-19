/**
 * Module: renderer/workbench/resources/spreadsheet-sheet
 * Responsibility: virtualized read-only spreadsheet grid with frozen rows/columns.
 * Boundary: renders saved values/styles only; never evaluates formulas or follows links.
 */
import type { PreviewCellStyle } from '@workspace/shared/resources'
import { Input } from '@workspace/ui/components/input'
import type { CSSProperties, ReactElement } from 'react'
import { columnName, fontStyle, type Axis, type Sheet } from './spreadsheet-geometry'
import { useSpreadsheetSheet, type SpreadsheetSheetModel } from './spreadsheet-sheet-state.ts'

type SheetCell = Sheet['cells'][number]

const cellBorders = (style: PreviewCellStyle): CSSProperties => ({
  borderTop: style.borders.top || undefined,
  borderRight: style.borders.right || undefined,
  borderBottom: style.borders.bottom || undefined,
  borderLeft: style.borders.left || undefined,
})

const cellAlignment = (style: PreviewCellStyle, cell: SheetCell | undefined): CSSProperties => ({
  textAlign: style.horizontal === 'general' ? 'left' : style.horizontal,
  justifyContent:
    style.horizontal === 'center' || (style.horizontal === 'general' && typeof cell?.value === 'boolean')
      ? 'center'
      : style.horizontal === 'right' || (style.horizontal === 'general' && typeof cell?.value === 'number')
        ? 'flex-end'
        : 'flex-start',
  alignItems: style.vertical === 'top' ? 'flex-start' : style.vertical === 'middle' ? 'center' : 'flex-end',
})

const cellStyle = ({
  style,
  cell,
  position,
  height,
  width,
  frozenRow,
  frozenColumn,
  selected,
  viewport,
}: {
  style: PreviewCellStyle
  cell: SheetCell | undefined
  position: { row: Axis; column: Axis }
  height: number
  width: number
  frozenRow: boolean
  frozenColumn: boolean
  selected: boolean
  viewport: SpreadsheetSheetModel['viewport']
}): CSSProperties => ({
  ...fontStyle(style.font),
  top: position.row.start + (frozenRow ? viewport.top : 0),
  left: position.column.start + (frozenColumn ? viewport.left : 0),
  width,
  height,
  zIndex: frozenRow && frozenColumn ? 4 : frozenRow || frozenColumn ? 3 : 1,
  backgroundColor: style.fill,
  ...cellBorders(style),
  whiteSpace: style.wrap ? 'pre-wrap' : 'pre',
  ...cellAlignment(style, cell),
  outline: selected ? '2px solid #2563eb' : undefined,
  outlineOffset: '-2px',
})

const SpreadsheetFormulaBar = ({ model, styles }: { model: SpreadsheetSheetModel; styles: PreviewCellStyle[] }): ReactElement => (
  <div className="bg-muted text-foreground flex flex-wrap items-center gap-2 border-b p-2 text-xs">
    <span className="w-14 shrink-0 font-mono" aria-label="所选单元格">
      {model.address}
    </span>
    <Input
      aria-label="公式栏"
      className="min-w-0 flex-1 bg-transparent py-1 font-mono"
      readOnly
      value={model.active?.formula ?? String(model.active?.value ?? '')}
      title={styles[model.active?.style ?? 0]?.numberFormat}
    />
    {model.active?.formula && !model.active.cached ? <span className="text-muted-foreground">缺少缓存值</span> : null}
  </div>
)

const SpreadsheetColumnHeaders = ({ model, sheet }: { model: SpreadsheetSheetModel; sheet: Sheet }): ReactElement => (
  <>
    {model.visibleColumns.map((column): ReactElement => (
      <div
        key={column.index}
        role="columnheader"
        aria-colindex={column.index + 1}
        className="absolute z-10 flex items-center justify-center border-r border-b border-[#d1d5db] bg-[#f3f4f6] text-xs"
        style={{ left: column.start + (column.index < sheet.freeze.columns ? model.viewport.left : 0), top: model.viewport.top, width: column.size, height: 28 }}
      >
        {columnName(column.index)}
      </div>
    ))}
  </>
)

const SpreadsheetRowHeader = ({ row, position, sheet, model }: { row: number; position: { row: Axis; column: Axis }; sheet: Sheet; model: SpreadsheetSheetModel }): ReactElement => (
  <div
    role="rowheader"
    className="absolute z-10 flex items-center justify-center border-r border-b border-[#d1d5db] bg-[#f3f4f6] text-xs"
    style={{ top: position.row.start + (position.row.index < sheet.freeze.rows ? model.viewport.top : 0), left: model.viewport.left, height: position.row.size, width: 48 }}
  >
    {row + 1}
  </div>
)

const SpreadsheetCell = ({
  cellKey,
  position,
  sheet,
  styles,
  model,
}: {
  cellKey: string
  position: { row: Axis; column: Axis }
  sheet: Sheet
  styles: PreviewCellStyle[]
  model: SpreadsheetSheetModel
}): ReactElement => {
  const mergedCell = model.merged.anchors.get(cellKey)
  const merge = mergedCell?.merge
  const cell = model.cells.get(cellKey)
  const style = styles[cell?.style ?? 0]!
  const rowIndex = merge?.row ?? position.row.index
  const columnIndex = merge?.column ?? position.column.index
  const height = mergedCell?.height ?? position.row.size
  const width = mergedCell?.width ?? position.column.size
  const frozenRow = position.row.index < sheet.freeze.rows
  const frozenColumn = position.column.index < sheet.freeze.columns
  const selected = model.selected.row === rowIndex && model.selected.column === columnIndex
  return (
    <div
      role="gridcell"
      id={`${model.gridId}-${rowIndex}-${columnIndex}`}
      aria-label={`${columnName(columnIndex)}${rowIndex + 1}：${cell?.text || '空白'}${cell?.formula && !cell.cached ? '；公式缺少缓存值，无法显示计算结果' : ''}`}
      aria-rowindex={rowIndex + 2}
      aria-colindex={columnIndex + 1}
      aria-selected={selected}
      aria-rowspan={merge?.rows}
      aria-colspan={merge?.columns}
      className="absolute flex cursor-cell overflow-hidden border-r border-b border-[#e5e7eb] px-1"
      onMouseDown={(event): void => {
        event.preventDefault()
        model.setSelected({ row: rowIndex, column: columnIndex })
        model.focusGrid()
      }}
      style={cellStyle({ style, cell, position, height, width, frozenRow, frozenColumn, selected, viewport: model.viewport })}
    >
      <span>
        {cell?.runs
          ? cell.runs.map((run, index): ReactElement => (
              <span key={index} style={fontStyle(run.font)}>
                {run.text}
              </span>
            ))
          : (cell?.text ?? '')}
      </span>
    </div>
  )
}

const SpreadsheetRow = ({
  row,
  entries,
  sheet,
  styles,
  model,
}: {
  row: number
  entries: [string, { row: Axis; column: Axis }][]
  sheet: Sheet
  styles: PreviewCellStyle[]
  model: SpreadsheetSheetModel
}): ReactElement => (
  <div role="row" aria-rowindex={row + 2} className="contents">
    {entries.map(([key, position]): ReactElement => (
      <SpreadsheetCell key={key} cellKey={key} position={position} sheet={sheet} styles={styles} model={model} />
    ))}
    <SpreadsheetRowHeader row={row} position={entries[0]![1]} sheet={sheet} model={model} />
  </div>
)

/** Render a small viewport plus frozen headings while retaining the source's physical row/column coordinates. */
export const SpreadsheetSheet = ({ sheet, styles }: { sheet: Sheet; styles: PreviewCellStyle[] }): ReactElement => {
  const { model, scrollRef } = useSpreadsheetSheet(sheet)
  return (
    <div className="min-w-0 overflow-hidden rounded-lg border bg-white text-black">
      <SpreadsheetFormulaBar model={model} styles={styles} />
      <div
        ref={scrollRef}
        className="relative h-[60vh] min-h-64 overflow-auto outline-offset-[-2px]"
        role="grid"
        aria-label={`只读工作表：${sheet.name}`}
        aria-readonly="true"
        aria-rowcount={sheet.rows.length + 1}
        aria-activedescendant={model.activeRow && model.activeColumn ? `${model.gridId}-${model.selected.row}-${model.selected.column}` : undefined}
        aria-colcount={sheet.columns.length}
        tabIndex={0}
        onScroll={model.onScroll}
        onCopy={(event): void => {
          event.preventDefault()
          event.clipboardData.setData('text/plain', model.active?.text ?? '')
        }}
        onKeyDown={model.onKeyDown}
      >
        <div className="relative" style={{ width: (model.columns.at(-1)?.start ?? 48) + (model.columns.at(-1)?.size ?? 0), height: (model.rows.at(-1)?.start ?? 28) + (model.rows.at(-1)?.size ?? 0) }}>
          <div role="row" aria-rowindex={1} className="contents">
            <SpreadsheetColumnHeaders model={model} sheet={sheet} />
          </div>
          {[...model.renderedRows].map(([row, entries]) => (
            <SpreadsheetRow key={row} row={row} entries={entries} sheet={sheet} styles={styles} model={model} />
          ))}
          <div className="absolute z-20 border-r border-b border-[#d1d5db] bg-[#e5e7eb]" style={{ top: model.viewport.top, left: model.viewport.left, width: 48, height: 28 }} />
        </div>
      </div>
    </div>
  )
}
