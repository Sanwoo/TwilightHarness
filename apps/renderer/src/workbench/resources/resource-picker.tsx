import type { ReactElement } from 'react'
import type { ResourceScope, ResourceList } from '@workspace/shared'
import { resourceKey } from '@workspace/shared/resources'
import { Button } from '@workspace/ui/components/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { openResource } from './resource-state.ts'

/** Open an authorized file or child conversation from the current session catalog. */
export const ResourcePicker = ({ scope, items, error, refresh }: { scope: ResourceScope; items: ResourceList; error: string; refresh: () => void }): ReactElement => {
  return (
    <div className="resource-picker flex flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-end gap-2">
        <Field className="min-w-0 flex-[1_1_200px]">
          <FieldLabel htmlFor={`resource-${scope.conversationId}`}>打开资源</FieldLabel>
          <Select
            value=""
            onValueChange={(key): void => {
              const item = items.find((row): boolean => resourceKey(row.resource) === key)
              if (item) openResource(scope, item.resource)
            }}
          >
            <SelectTrigger id={`resource-${scope.conversationId}`} className="w-full">
              <SelectValue placeholder="选择资源" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {items.map((item): ReactElement => (
                  <SelectItem key={resourceKey(item.resource)} value={resourceKey(item.resource)}>
                    {item.title}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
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
