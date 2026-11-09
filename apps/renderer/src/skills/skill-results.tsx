import type { ReactElement } from 'react'
import type { SkillSummary } from '@workspace/contracts'

export const SkillCard = ({ value }: { value: unknown }): ReactElement => {
  const data = value as { summary: SkillSummary; file: string; text: string }
  return (
    <article className="space-y-2 rounded border p-3">
      <p className="font-medium">
        {data.summary.name} · v{data.summary.version}
      </p>
      <p className="text-muted-foreground text-xs break-all">{data.summary.source?.path ?? data.file}</p>
      <pre className="max-h-80 overflow-auto text-sm break-words whitespace-pre-wrap">{data.text}</pre>
    </article>
  )
}
export const SkillsView = ({ value }: { value: unknown }): ReactElement => (
  <div className="space-y-3">
    {(value as { summary: { name: string } }[]).map((skill) => (
      <SkillCard key={skill.summary.name} value={skill} />
    ))}
  </div>
)
