/** Presentational toolbar and status controls for the resource preview. */

import type { ReactElement } from 'react'
import type { PreviewFormat } from '@workspace/shared/resources'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { SelectControl } from '@workspace/ui/composites/select-control'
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
          <SelectControl
            id={formatId}
            ariaLabel="预览格式"
            triggerClassName="w-auto"
            value={format}
            onValueChange={(value): void => selectFormat(value as PreviewFormat)}
            options={formats.map((item) => ({ value: item, label: formatNames[item] }))}
          />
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
