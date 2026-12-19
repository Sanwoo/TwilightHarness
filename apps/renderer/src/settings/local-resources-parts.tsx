/**
 * Module: renderer/settings/local-resources-parts
 * Responsibility: local resources header, refresh control and project creation form.
 * Boundary: controlled inputs and callbacks; workspace state stays in LocalResourcesSettings.
 */
import type { FormEvent, ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Input } from '@workspace/ui/components/input'

/** Title, refresh action and local resource scope description. */
export const LocalResourcesHeader = ({ disabled, onRefresh }: { disabled: boolean; onRefresh: () => void }): ReactElement => (
  <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-medium">本地资源与设置</h2>
      <Button disabled={disabled} onClick={onRefresh}>
        读取本地工作区
      </Button>
    </div>
    <p className="text-muted-foreground text-sm">在本机授权目录。支持 UTF-8 md / txt / csv；每个项目最多 100 个文件、合计 50 MB，单文件最多 10 MB。</p>
  </>
)

/** Validated project name input for creating a local workspace project. */
export const LocalProjectCreateForm = ({
  name,
  busy,
  onChange,
  onSubmit,
}: {
  name: string
  busy: boolean
  onChange: (name: string) => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
}): ReactElement => (
  <form className="settings-inline-form" onSubmit={onSubmit}>
    <Input aria-label="本地项目名称" value={name} maxLength={80} required onChange={(event): void => onChange(event.target.value)} className="min-w-0 flex-1" />
    <Button disabled={busy}>创建本地项目</Button>
  </form>
)
