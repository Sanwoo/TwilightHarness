import type { ReactElement } from 'react'
import { type ResourceScope, type ResourceList, resourceKey } from '@workspace/shared/resources'
import { Button } from '@workspace/ui/components/button'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { openResource } from './resource-state.ts'

/** Open an authorized file or child conversation from the current session catalog. */
export const ResourcePicker = ({ scope, items, error, refresh }: { scope: ResourceScope; items: ResourceList; error: string; refresh: () => void }): ReactElement => {
  return (
    <div className="resource-picker flex flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-end gap-2">
        <Field className="min-w-0 flex-[1_1_200px]">
          <FieldLabel htmlFor={`resource-${scope.conversationId}`}>打开资源</FieldLabel>
          <SelectControl
            id={`resource-${scope.conversationId}`}
            triggerClassName="w-full"
            placeholder="选择资源"
            value=""
            options={items.map((item) => ({ value: resourceKey(item.resource), label: item.title }))}
            onValueChange={(key): void => {
              const selected = items.find((row): boolean => resourceKey(row.resource) === key)
              if (selected) openResource(scope, selected.resource)
            }}
          />
        </Field>
        <Button variant="ghost" size="sm" onClick={refresh}>
          刷新目录
        </Button>
      </div>
      {items.length === 1000 ? <p role="status">资源目录已达到 1,000 项显示上限。</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  )
}
