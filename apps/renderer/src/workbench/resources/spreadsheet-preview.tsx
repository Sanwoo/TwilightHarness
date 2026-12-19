import type { SpreadsheetPreview } from '@workspace/shared/resources'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@workspace/ui/components/tabs'
import { useState, type ReactElement } from 'react'

import { SpreadsheetSheet } from './spreadsheet-sheet'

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
