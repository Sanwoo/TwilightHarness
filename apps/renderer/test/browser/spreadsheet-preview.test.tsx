import { expect, test } from 'vitest'
import type { SpreadsheetPreview } from '@workspace/shared/resources'
import { mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import { SpreadsheetFilePreview } from '../../src/workbench/resources/spreadsheet-preview.tsx'
import '../../src/styles/globals.css'

test('spreadsheet arrows skip merged cells and expose a stable active cell', async () => {
  const workbook: SpreadsheetPreview = {
    notices: [],
    formulas: 1,
    missingResults: 1,
    styles: [
      {
        font: { family: 'Arial', size: 12, color: '#000000', bold: false, italic: false, underline: false, strike: false },
        fill: '#ffffff',
        borders: { top: '', right: '', bottom: '', left: '' },
        horizontal: 'general',
        vertical: 'middle',
        wrap: false,
        numberFormat: 'General',
      },
    ],
    sheets: [
      {
        name: 'Sheet 1',
        state: 'visible',
        rows: [{ size: 24, hidden: false }],
        columns: Array.from({ length: 4 }, () => ({ size: 100, hidden: false })),
        freeze: { rows: 0, columns: 0 },
        merges: [{ row: 0, column: 0, rows: 1, columns: 2 }],
        cells: [
          { row: 0, column: 0, text: 'Merged value', value: 'Merged value', cached: true, style: 0 },
          { row: 0, column: 3, text: '', value: null, formula: '=1+1', cached: false, style: 0 },
        ],
      },
    ],
  }
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() => fixture.root.render(<SpreadsheetFilePreview workbook={workbook} />))
    const grid = fixture.container.querySelector<HTMLElement>('[role="grid"]')!
    expect(grid.querySelector('[aria-selected="true"]')?.textContent).toBe('Merged value')
    expect(grid.querySelector('[aria-selected="true"]')?.getAttribute('aria-label')).toBe('A1：Merged value')
    await settleBrowserTest(() => grid.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
    expect(fixture.container.querySelector('[aria-label="所选单元格"]')?.textContent).toBe('C1')
    expect(grid.querySelector('[aria-selected="true"]')?.getAttribute('aria-label')).toBe('C1：空白')
    expect(fixture.container.querySelector<HTMLInputElement>('[aria-label="公式栏"]')!.value).toBe('')
    expect(grid.querySelector('[role="row"]')).not.toBeNull()
    expect(document.getElementById(grid.getAttribute('aria-activedescendant')!)?.getAttribute('aria-label')).toBe('C1：空白')
    await settleBrowserTest(() => grid.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })))
    expect(fixture.container.querySelector<HTMLInputElement>('[aria-label="公式栏"]')!.value).toBe('Merged value')
    const clipboard = new DataTransfer()
    grid.dispatchEvent(new ClipboardEvent('copy', { clipboardData: clipboard, bubbles: true }))
    expect(clipboard.getData('text/plain')).toBe('Merged value')
    await settleBrowserTest(() => grid.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
    await settleBrowserTest(() => grid.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
    expect(document.getElementById(grid.getAttribute('aria-activedescendant')!)?.getAttribute('aria-label')).toBe('D1：空白；公式缺少缓存值，无法显示计算结果')
  } finally {
    await fixture.dispose()
  }
})
