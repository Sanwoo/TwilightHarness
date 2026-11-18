import type { PreviewCellStyle, SpreadsheetPreview } from '@workspace/shared/resources'
import { Input } from '@workspace/ui/components/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@workspace/ui/components/tabs'
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react'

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
const axisBoundary = <T,>(values: readonly T[], matches: (value: T) => boolean): number => {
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
            <TabsTrigger key={item.name} value={item.name} className="max-w-60 flex-none truncate" title={item.name}>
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
  const gridId = useId()
  const scroll = useRef<HTMLDivElement>(null)
  const scrollFrame = useRef<number | undefined>(undefined)
  const [viewport, setViewport] = useState({ top: 0, left: 0, height: 560, width: 800 })
  const rows = useMemo(() => axis(sheet.rows, 28), [sheet.rows])
  const columns = useMemo(() => axis(sheet.columns, 48), [sheet.columns])
  const [requested, setSelected] = useState({ row: rows[0]?.index ?? 0, column: columns[0]?.index ?? 0 })
  const cells = useMemo(() => new Map(sheet.cells.map((cell) => [`${cell.row}:${cell.column}`, cell])), [sheet.cells])
  const merged = useMemo(() => {
    const anchors = new Map<string, { merge: Sheet['merges'][number]; row?: Axis; column?: Axis; height: number; width: number }>()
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
  }, [sheet.merges, sheet.rows, sheet.columns, rows, columns])
  useEffect((): (() => void) => {
    const container = scroll.current!
    const observer = new ResizeObserver((): void => setViewport((current) => ({ ...current, width: container.clientWidth, height: container.clientHeight })))
    observer.observe(container)
    return (): void => {
      observer.disconnect()
      if (scrollFrame.current !== undefined) cancelAnimationFrame(scrollFrame.current)
    }
  }, [])
  const visibleRows = visibleAxis(rows, sheet.freeze.rows, viewport.top, viewport.height)
  const visibleColumns = visibleAxis(columns, sheet.freeze.columns, viewport.left, viewport.width)
  const selected = merged.covered(requested.row, requested.column) ?? requested
  const active = cells.get(`${selected.row}:${selected.column}`)
  const address = `${columnName(selected.column)}${selected.row + 1}`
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
  const activeMerge = merged.anchors.get(`${selected.row}:${selected.column}`)
  const activeRow = activeMerge?.row ?? rows.find((row) => row.index === selected.row)
  const activeColumn = activeMerge?.column ?? columns.find((column) => column.index === selected.column)
  if (activeRow && activeColumn) displayed.set(`${selected.row}:${selected.column}`, { row: activeRow, column: activeColumn })
  const renderedRows = new Map<number, [string, { row: Axis; column: Axis }][]>()
  displayed.forEach((position, key) => {
    const row = merged.anchors.get(key)?.merge.row ?? position.row.index
    const entries = renderedRows.get(row)
    if (entries) entries.push([key, position])
    else renderedRows.set(row, [[key, position]])
  })
  const frozenHeight = 28 + rows.filter((row) => row.index < sheet.freeze.rows).reduce((sum, row) => sum + row.size, 0)
  const frozenWidth = 48 + columns.filter((column) => column.index < sheet.freeze.columns).reduce((sum, column) => sum + column.size, 0)
  return (
    <div className="min-w-0 overflow-hidden rounded-lg border bg-white text-black">
      <div className="bg-muted text-foreground flex flex-wrap items-center gap-2 border-b p-2 text-xs">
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
        {active?.formula && !active.cached ? <span className="text-muted-foreground">缺少缓存值</span> : null}
      </div>
      <div
        ref={scroll}
        className="relative h-[60vh] min-h-64 overflow-auto outline-offset-[-2px]"
        role="grid"
        aria-label={`只读工作表：${sheet.name}`}
        aria-readonly="true"
        aria-rowcount={sheet.rows.length + 1}
        aria-activedescendant={activeRow && activeColumn ? `${gridId}-${selected.row}-${selected.column}` : undefined}
        aria-colcount={sheet.columns.length}
        tabIndex={0}
        onScroll={(): void => {
          if (scrollFrame.current !== undefined) return
          scrollFrame.current = requestAnimationFrame((): void => {
            scrollFrame.current = undefined
            const container = scroll.current!
            setViewport((current) => (current.top === container.scrollTop && current.left === container.scrollLeft ? current : { ...current, top: container.scrollTop, left: container.scrollLeft }))
          })
        }}
        onCopy={(event): void => {
          event.preventDefault()
          event.clipboardData.setData('text/plain', active?.text ?? '')
        }}
        onKeyDown={(event): void => {
          if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return
          event.preventDefault()
          const merge = activeMerge?.merge
          const nextRow = event.key === 'ArrowDown' ? selected.row + (merge?.rows ?? 1) : event.key === 'ArrowUp' ? selected.row - 1 : selected.row
          const nextColumn = event.key === 'ArrowRight' ? selected.column + (merge?.columns ?? 1) : event.key === 'ArrowLeft' ? selected.column - 1 : selected.column
          const r = event.key === 'ArrowUp' ? axisBoundary(rows, (row) => row.index > nextRow) - 1 : axisBoundary(rows, (row) => row.index >= nextRow)
          const c = event.key === 'ArrowLeft' ? axisBoundary(columns, (column) => column.index > nextColumn) - 1 : axisBoundary(columns, (column) => column.index >= nextColumn)
          const targetRow = event.key === 'ArrowLeft' || event.key === 'ArrowRight' ? activeRow : rows[r]
          const targetColumn = event.key === 'ArrowUp' || event.key === 'ArrowDown' ? activeColumn : columns[c]
          if (!targetRow || !targetColumn) return
          const target = merged.covered(targetRow.index, targetColumn.index) ?? { row: targetRow.index, column: targetColumn.index }
          setSelected(target)
          const region = merged.anchors.get(`${target.row}:${target.column}`)
          const row = region?.row ?? targetRow
          const column = region?.column ?? targetColumn
          const container = scroll.current!
          if (row.index >= sheet.freeze.rows) {
            if (row.start < container.scrollTop + frozenHeight) container.scrollTop = row.start - frozenHeight
            else if (row.start + row.size > container.scrollTop + container.clientHeight) container.scrollTop = row.start + row.size - container.clientHeight
          }
          if (column.index >= sheet.freeze.columns) {
            if (column.start < container.scrollLeft + frozenWidth) container.scrollLeft = column.start - frozenWidth
            else if (column.start + column.size > container.scrollLeft + container.clientWidth) container.scrollLeft = column.start + column.size - container.clientWidth
          }
        }}
      >
        <div className="relative" style={{ width: (columns.at(-1)?.start ?? 48) + (columns.at(-1)?.size ?? 0), height: (rows.at(-1)?.start ?? 28) + (rows.at(-1)?.size ?? 0) }}>
          <div role="row" aria-rowindex={1} className="contents">
            {visibleColumns.map((column): ReactElement => (
              <div
                key={column.index}
                role="columnheader"
                aria-colindex={column.index + 1}
                className="absolute z-10 flex items-center justify-center border-r border-b border-[#d1d5db] bg-[#f3f4f6] text-xs"
                style={{ left: column.start + (column.index < sheet.freeze.columns ? viewport.left : 0), top: viewport.top, width: column.size, height: 28 }}
              >
                {columnName(column.index)}
              </div>
            ))}
          </div>
          {[...renderedRows].map(([row, entries]) => (
            <div key={row} role="row" aria-rowindex={row + 2} className="contents">
              {entries.map(([key, position]): ReactElement | null => {
                const mergedCell = merged.anchors.get(key)
                const merge = mergedCell?.merge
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
                    id={`${gridId}-${rowIndex}-${columnIndex}`}
                    aria-label={`${columnName(columnIndex)}${rowIndex + 1}：${cell?.text || '空白'}${cell?.formula && !cell.cached ? '；公式缺少缓存值，无法显示计算结果' : ''}`}
                    aria-rowindex={rowIndex + 2}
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
              <div
                role="rowheader"
                className="absolute z-10 flex items-center justify-center border-r border-b border-[#d1d5db] bg-[#f3f4f6] text-xs"
                style={{ top: entries[0]![1].row.start + (entries[0]![1].row.index < sheet.freeze.rows ? viewport.top : 0), left: viewport.left, height: entries[0]![1].row.size, width: 48 }}
              >
                {row + 1}
              </div>
            </div>
          ))}

          <div className="absolute z-20 border-r border-b border-[#d1d5db] bg-[#e5e7eb]" style={{ top: viewport.top, left: viewport.left, width: 48, height: 28 }} />
        </div>
      </div>
    </div>
  )
}
