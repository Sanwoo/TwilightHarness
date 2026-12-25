import type { ReactElement } from 'react'
import type { BuiltinResourceResults, BuiltinResultTypes } from './builtin-plugin-types.ts'

export const SkillCard = ({ value }: { value: BuiltinResultTypes['skill'] }): ReactElement => (
  <article className="flex min-w-0 flex-col gap-2 rounded-lg border p-3">
    <p className="font-medium">
      {value.summary.name} · v{value.summary.version}
    </p>
    <p className="text-muted-foreground text-xs break-all">{value.summary.source?.path ?? value.file}</p>
    <pre className="max-h-80 overflow-auto text-sm break-words whitespace-pre-wrap">{value.text}</pre>
  </article>
)
export const SkillsView = ({ value }: { value: BuiltinResourceResults['skills'] }): ReactElement => (
  <div className="flex min-w-0 flex-col gap-3">
    {value.map((skill) => (
      <SkillCard key={skill.summary.name} value={skill} />
    ))}
  </div>
)
