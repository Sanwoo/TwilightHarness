import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import type { PreviewCellStyle, SpreadsheetPreview } from '@workspace/contracts'
import { Input } from '@workspace/ui/components/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@workspace/ui/components/tabs'

type Sheet = SpreadsheetPreview['sheets'][number]
interface Axis {
  index: number
  start: number
  size: number
}
const axis = (dimensions: Sheet['rows'], heading: number): Axis[] => {
  let position = heading
  return dimensions.flatMap((item, index): Axis[] => {
    if (item.hidden || item.size === 0) return []
    const current = { index, start: position, size: item.size }
    position += item.size
    return [current]
  })
}
/** Locate the first matching coordinate in a sorted axis, including hidden-row gaps. */
const axisBoundary = (values: Axis[], matches: (value: Axis) => boolean): number => {
  let low = 0
  let high = values.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (matches(values[middle]!)) high = middle
    else low = middle + 1
  }
  return low
}
const visibleAxis = (values: Axis[], freeze: number, start: number, size: number): Axis[] => {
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
const axisOffsets = (dimensions: Sheet['rows']): number[] => {
  const result = [0]
  dimensions.forEach((value) => result.push(result[result.length - 1]! + (value.hidden ? 0 : value.size)))
  return result
}
const columnName = (column: number): string => {
  let name = ''
  for (let next = column + 1; next > 0; next = Math.floor((next - 1) / 26)) name = String.fromCharCode(65 + ((next - 1) % 26)) + name
  return name
}
const fontStyle = (font: PreviewCellStyle['font']): CSSProperties => ({
  fontFamily: font.family,
  fontSize: `${(font.size * 4) / 3}px`,
  color: font.color,
  fontWeight: font.bold ? 'bold' : 'normal',
  fontStyle: font.italic ? 'italic' : 'normal',
  textDecoration: [font.underline ? 'underline' : '', font.strike ? 'line-through' : ''].join(' '),
})

/** Saved values and styles only. The grid never evaluates formulas, hyperlinks, drawings or external connections. */
export const SpreadsheetFilePreview = ({ workbook }: { workbook: SpreadsheetPreview }): ReactElement => {
  const [selected, setSelected] = useState('')
  const visible = workbook.sheets.filter((sheet) => sheet.state === 'visible')
  const sheet = visible.find((item) => item.name === selected) ?? visible[0]
  return (
    <div className="grid min-w-0 gap-2" data-spreadsheet-preview>
      {workbook.notices.length ? (
        <p role="note" className="text-sm">
          未呈现：{workbook.notices.join('、')}。请用系统应用查看。
        </p>
      ) : null}
      {workbook.formulas ? (
        <p role="note" className="text-muted-foreground text-xs">
          公式仅显示已保存的缓存值，不重算。{workbook.missingResults ? `${workbook.missingResults} 个公式缺少缓存，单元格保持空白。` : '缓存可能与当前公式不一致。'}
        </p>
      ) : null}
      <Tabs value={sheet?.name ?? ''} onValueChange={setSelected}>
        {sheet ? (
          <TabsContent key={sheet.name} value={sheet.name}>
            <SpreadsheetSheet sheet={sheet} styles={workbook.styles} />
          </TabsContent>
        ) : (
          <p>没有可见工作表。</p>
        )}
        <TabsList variant="line" className="w-full justify-start overflow-x-auto" aria-label="工作表">
          {visible.map((item): ReactElement => (
            <TabsTrigger key={item.name} value={item.name}>
              {item.name}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {visible.length !== workbook.sheets.length ? <p className="text-muted-foreground text-xs">{workbook.sheets.length - visible.length} 个工作表已按来源设置隐藏。</p> : null}
    </div>
  )
}

/** Render a small viewport plus frozen headings while retaining the source's physical row/column coordinates. */
const SpreadsheetSheet = ({ sheet, styles }: { sheet: Sheet; styles: PreviewCellStyle[] }): ReactElement => {
  const scroll = useRef<HTMLDivElement>(null)
  const [viewport, setViewport] = useState({ top: 0, left: 0, height: 560, width: 800 })
  const rows = useMemo(() => axis(sheet.rows, 28), [sheet.rows])
  const columns = useMemo(() => axis(sheet.columns, 48), [sheet.columns])
  const [selected, setSelected] = useState({ row: rows[0]?.index ?? 0, column: columns[0]?.index ?? 0 })
  const cells = useMemo(() => new Map(sheet.cells.map((cell) => [`${cell.row}:${cell.column}`, cell])), [sheet.cells])
  const merged = useMemo(() => {
    const anchors = new Map<string, { merge: Sheet['merges'][number]; row?: Axis; column?: Axis; height: number; width: number }>()
    const rowOffsets = axisOffsets(sheet.rows)
    const columnOffsets = axisOffsets(sheet.columns)
    const covered = new Set<string>()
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
      Array.from({ length: merge.rows }, (_, row) =>
        Array.from({ length: merge.columns }, (_, column): void => {
          if (row || column) covered.add(`${merge.row + row}:${merge.column + column}`)
        }),
      )
    })
    return { anchors, covered }
  }, [sheet.merges, sheet.rows, sheet.columns, rows, columns])
  useEffect((): (() => void) => {
    const container = scroll.current!
    const observer = new ResizeObserver((): void => setViewport((current) => ({ ...current, width: container.clientWidth, height: container.clientHeight })))
    observer.observe(container)
    return (): void => observer.disconnect()
  }, [])
  const visibleRows = visibleAxis(rows, sheet.freeze.rows, viewport.top, viewport.height)
  const visibleColumns = visibleAxis(columns, sheet.freeze.columns, viewport.left, viewport.width)
  const active = cells.get(`${selected.row}:${selected.column}`)
  const address = `${columnName(selected.column)}${selected.row + 1}`
  const displayed = new Map(visibleRows.flatMap((row) => visibleColumns.map((column): [string, { row: Axis; column: Axis }] => [`${row.index}:${column.index}`, { row, column }])))
  merged.anchors.forEach(({ merge, row, column }): void => {
    const firstRow = visibleRows[axisBoundary(visibleRows, (value) => value.index >= merge.row)]
    const firstColumn = visibleColumns[axisBoundary(visibleColumns, (value) => value.index >= merge.column)]
    if (row && column && firstRow && firstColumn && firstRow.index < merge.row + merge.rows && firstColumn.index < merge.column + merge.columns)
      displayed.set(`${merge.row}:${merge.column}`, { row, column })
  })
  return (
    <div className="min-w-0 overflow-hidden rounded border bg-white text-black">
      <div className="flex items-center gap-2 border-b px-2 py-1 text-xs">
        <span className="w-14 shrink-0 font-mono" aria-label="所选单元格">
          {address}
        </span>
        <Input
          aria-label="公式栏"
          className="min-w-0 flex-1 bg-transparent py-1 font-mono"
          readOnly
          value={active?.formula ?? String(active?.value ?? '')}
          title={styles[active?.style ?? 0]?.numberFormat}
        />
        {active?.formula && !active.cached ? <span>缺少缓存值</span> : null}
      </div>
      <div
        ref={scroll}
        className="relative h-[60vh] min-h-64 overflow-auto outline-offset-[-2px]"
        role="grid"
        aria-label={`只读工作表：${sheet.name}`}
        aria-readonly="true"
        aria-rowcount={sheet.rows.length}
        aria-colcount={sheet.columns.length}
        tabIndex={0}
        onScroll={(event): void => {
          const { scrollTop, scrollLeft } = event.currentTarget
          setViewport((current) => ({ ...current, top: scrollTop, left: scrollLeft }))
        }}
        onCopy={(event): void => {
          event.preventDefault()
          event.clipboardData.setData('text/plain', active?.text ?? '')
        }}
        onKeyDown={(event): void => {
          if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return
          event.preventDefault()
          const r = axisBoundary(rows, (row) => row.index >= selected.row)
          const c = axisBoundary(columns, (column) => column.index >= selected.column)
          const row = rows[Math.min(rows.length - 1, Math.max(0, r + (event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0)))]
          const column = columns[Math.min(columns.length - 1, Math.max(0, c + (event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0)))]
          if (!row || !column) return
          setSelected({ row: row.index, column: column.index })
          const container = scroll.current!
          if (row.index >= sheet.freeze.rows && (row.start < container.scrollTop + 28 || row.start + row.size > container.scrollTop + container.clientHeight)) container.scrollTop = row.start - 28
          if (column.index >= sheet.freeze.columns && (column.start < container.scrollLeft + 48 || column.start + column.size > container.scrollLeft + container.clientWidth))
            container.scrollLeft = column.start - 48
        }}
      >
        <div className="relative" style={{ width: (columns.at(-1)?.start ?? 48) + (columns.at(-1)?.size ?? 0), height: (rows.at(-1)?.start ?? 28) + (rows.at(-1)?.size ?? 0) }}>
          {[...displayed].map(([key, position]): ReactElement | null => {
            const mergedCell = merged.anchors.get(key)
            const merge = mergedCell?.merge
            if (!merge && merged.covered.has(key)) return null
            const cell = cells.get(key)
            const style = styles[cell?.style ?? 0]!
            const rowIndex = merge?.row ?? position.row.index
            const columnIndex = merge?.column ?? position.column.index
            const height = mergedCell?.height ?? position.row.size
            const width = mergedCell?.width ?? position.column.size
            const frozenRow = position.row.index < sheet.freeze.rows
            const frozenColumn = position.column.index < sheet.freeze.columns
            return (
              <div
                key={key}
                role="gridcell"
                aria-label={`${columnName(columnIndex)}${rowIndex + 1}`}
                aria-rowindex={rowIndex + 1}
                aria-colindex={columnIndex + 1}
                aria-selected={selected.row === rowIndex && selected.column === columnIndex}
                aria-rowspan={merge?.rows}
                aria-colspan={merge?.columns}
                className="absolute flex cursor-cell overflow-hidden border-r border-b border-[#e5e7eb] px-1"
                onMouseDown={(event): void => {
                  event.preventDefault()
                  setSelected({ row: rowIndex, column: columnIndex })
                  scroll.current!.focus()
                }}
                style={{
                  ...fontStyle(style.font),
                  top: position.row.start + (frozenRow ? viewport.top : 0),
                  left: position.column.start + (frozenColumn ? viewport.left : 0),
                  width,
                  height,
                  zIndex: frozenRow && frozenColumn ? 4 : frozenRow || frozenColumn ? 3 : 1,
                  backgroundColor: style.fill,
                  borderTop: style.borders.top || undefined,
                  borderRight: style.borders.right || undefined,
                  borderBottom: style.borders.bottom || undefined,
                  borderLeft: style.borders.left || undefined,
                  whiteSpace: style.wrap ? 'pre-wrap' : 'pre',
                  textAlign: style.horizontal === 'general' ? 'left' : style.horizontal,
                  justifyContent:
                    style.horizontal === 'center' || (style.horizontal === 'general' && typeof cell?.value === 'boolean')
                      ? 'center'
                      : style.horizontal === 'right' || (style.horizontal === 'general' && typeof cell?.value === 'number')
                        ? 'flex-end'
                        : 'flex-start',
                  alignItems: style.vertical === 'top' ? 'flex-start' : style.vertical === 'middle' ? 'center' : 'flex-end',
                  outline: selected.row === rowIndex && selected.column === columnIndex ? '2px solid #2563eb' : undefined,
                  outlineOffset: '-2px',
                }}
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
          })}
          {visibleColumns.map((column): ReactElement => (
            <div
              key={column.index}
              role="columnheader"
              className="absolute z-10 flex items-center justify-center border-r border-b border-[#d1d5db] bg-[#f3f4f6] text-xs"
              style={{ left: column.start + (column.index < sheet.freeze.columns ? viewport.left : 0), top: viewport.top, width: column.size, height: 28 }}
            >
              {columnName(column.index)}
            </div>
          ))}
          {visibleRows.map((row): ReactElement => (
            <div
              key={row.index}
              role="rowheader"
              className="absolute z-10 flex items-center justify-center border-r border-b border-[#d1d5db] bg-[#f3f4f6] text-xs"
              style={{ top: row.start + (row.index < sheet.freeze.rows ? viewport.top : 0), left: viewport.left, height: row.size, width: 48 }}
            >
              {row.index + 1}
            </div>
          ))}
          <div className="absolute z-20 border-r border-b border-[#d1d5db] bg-[#e5e7eb]" style={{ top: viewport.top, left: viewport.left, width: 48, height: 28 }} />
        </div>
      </div>
    </div>
  )
}
