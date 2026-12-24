import { expect, test } from 'vitest'
import type { SpreadsheetPreview } from '@workspace/shared/resources'
import { mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import { SpreadsheetFilePreview } from '../../src/workbench/resources/spreadsheet-preview.tsx'
import '../../src/styles/globals.css'

test('large sheet virtualizer updates visible cells after scrolling', async (): Promise<void> => {
  const workbook: SpreadsheetPreview = {
    notices: [],
    formulas: 0,
    missingResults: 0,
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
        rows: Array.from({ length: 80 }, () => ({ size: 28, hidden: false })),
        columns: Array.from({ length: 12 }, () => ({ size: 100, hidden: false })),
        freeze: { rows: 1, columns: 1 },
        merges: [],
        cells: [{ row: 40, column: 3, text: 'FarCell', value: 'FarCell', cached: true, style: 0 }],
      },
    ],
  }
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() => fixture.root.render(<SpreadsheetFilePreview workbook={workbook} />))
    const grid = fixture.container.querySelector<HTMLElement>('[role="grid"]')!
    grid.style.height = '300px'
    grid.style.width = '600px'
    expect(grid.querySelector('[aria-label="D41：FarCell"]')).toBeNull()
    await settleBrowserTest(() => {
      grid.scrollTop = 28 * 40
      grid.dispatchEvent(new Event('scroll'))
    })
    await settleBrowserTest()
    expect(grid.querySelector('[aria-label="D41：FarCell"]')).not.toBeNull()
  } finally {
    await fixture.dispose()
  }
})
