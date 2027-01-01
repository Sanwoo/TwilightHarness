import type { ReactElement } from 'react'
import type { BuiltinResourceResults, BuiltinResultTypes } from './builtin-plugin-types.ts'
import { copyCodeText } from '../workbench/markdown/code-copy.ts'
import { HighlightedCodeBlock } from '../workbench/markdown/code-block-view.tsx'

export const SkillCard = ({ value }: { value: BuiltinResultTypes['skill'] }): ReactElement => (
  <article className="flex min-w-0 flex-col gap-2 rounded-lg border p-3">
    <p className="font-medium">
      {value.summary.name} · v{value.summary.version}
    </p>
    <p className="text-muted-foreground text-xs break-all">{value.summary.source?.path ?? value.file}</p>
    <HighlightedCodeBlock source={value.text} language="markdown" onCopy={copyCodeText} contentClassName="max-h-80 overflow-y-auto" />
  </article>
)
export const SkillsView = ({ value }: { value: BuiltinResourceResults['skills'] }): ReactElement => (
  <div className="flex min-w-0 flex-col gap-3">
    {value.map((skill) => (
      <SkillCard key={skill.summary.name} value={skill} />
    ))}
  </div>
)
