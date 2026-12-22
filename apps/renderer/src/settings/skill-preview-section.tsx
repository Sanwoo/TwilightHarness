import { Button } from '@workspace/ui/components/button'
import { Input } from '@workspace/ui/components/input'
import type { ReactElement } from 'react'
import { SkillCard } from '../plugins/skill-results.tsx'
import type { Loaded } from './skill-settings-types.ts'

/** Loaded skill body and explicitly addressed references. */
export const SkillPreviewSection = ({
  loaded,
  file,
  busy,
  onFileChange,
  onRead,
}: {
  loaded: Loaded | null
  file: string
  busy: boolean
  onFileChange: (file: string) => void
  onRead: (name: string, file?: string) => void
}): ReactElement | null =>
  loaded ? (
    <div className="settings-fields" aria-label="Skill 正文预览">
      <SkillCard value={loaded} />
      {loaded.references.map((reference) => (
        <Button
          key={reference}
          type="button"
          variant="ghost"
          size="sm"
          className="settings-text-action h-auto max-w-full justify-start self-start py-2 text-left wrap-anywhere whitespace-normal"
          disabled={busy}
          onClick={(): void => {
            onRead(loaded.summary.name, reference)
          }}
        >
          {reference}
        </Button>
      ))}
      <form
        className="settings-inline-form"
        onSubmit={(event): void => {
          event.preventDefault()
          onRead(loaded.summary.name, file)
        }}
      >
        <Input aria-label="Skill 相对引用" value={file} onChange={(event): void => onFileChange(event.target.value)} placeholder="references/example.md" />
        <Button type="submit" disabled={busy || !file.trim()}>
          读取引用
        </Button>
      </form>
    </div>
  ) : null
