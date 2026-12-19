/** Presentational toolbar and status controls for the resource preview. */

import type { ReactElement } from 'react'
import type { PreviewFormat } from '@workspace/shared/resources'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import type { ResourcePreviewController } from './resource-preview-state.ts'

const formatNames: Record<PreviewFormat, string> = { auto: '自动', markdown: 'Markdown', code: '代码 / 源码', text: '纯文本', html: 'HTML', spreadsheet: '电子表格' }

/** Format selector, reload and cancellable preview controls. */
export const ResourcePreviewToolbar = ({ controller }: { controller: ResourcePreviewController }): ReactElement => {
  const { pathResource, formatId, format, selectFormat, formats, reload, cancel, busy } = controller
  return (
    <div className="flex flex-wrap items-center gap-2">
      {pathResource ? (
        <Field orientation="horizontal" className="w-auto">
          <FieldLabel htmlFor={formatId}>格式</FieldLabel>
          <Select value={format} onValueChange={(value): void => selectFormat(value as PreviewFormat)}>
            <SelectTrigger id={formatId} aria-label="预览格式" className="w-auto">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="auto">自动</SelectItem>
                {formats
                  .filter((item) => item !== 'auto')
                  .map((item): ReactElement => (
                    <SelectItem key={item} value={item}>
                      {formatNames[item]}
                    </SelectItem>
                  ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
      ) : null}
      <Button variant="ghost" size="sm" onClick={reload}>
        重新加载
      </Button>
      {busy ? (
        <Button variant="ghost" size="sm" onClick={cancel}>
          取消预览
        </Button>
      ) : null}
    </div>
  )
}

/** Error alert or loading placeholder shown above valid content. */
export const ResourcePreviewStatus = ({ error, valid }: { error: string; valid: boolean }): ReactElement | null =>
  error ? (
    <Alert variant="destructive">
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  ) : !valid ? (
    <p role="status">正在渲染文档…</p>
  ) : null
