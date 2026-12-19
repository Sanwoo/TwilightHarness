/**
 * Module: renderer/plugins/declarative-setting
 * Responsibility: declarative plugin setting editor with conflict resolution and retry controls.
 * Boundary: composes the setting controller into a textarea-based JSON editor.
 */
import type { ReactElement } from 'react'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import { Textarea } from '@workspace/ui/components/textarea'
import { DraftConflict } from '../app/draft-conflict.tsx'
import { useDeclarativeSettingController, type DeclarativeSettingController } from './declarative-setting-state.ts'

const DeclarativeSettingView = ({ pluginId, id, controller }: { pluginId: string; id: string; controller: DeclarativeSettingController }): ReactElement => {
  const { draft, revision, setDraft, busy, message, loading, conflict, readingError, retry, reload, rebase, save } = controller
  return (
    <div className="flex flex-col items-start gap-2">
      {conflict ? <DraftConflict disabled={busy || loading} reload={reload} rebase={rebase} /> : null}
      <label className="w-full text-sm">
        {id}
        <Textarea className="mt-2 font-mono" aria-label={`${pluginId} ${id}`} value={draft} onChange={(event) => setDraft(event.target.value)} disabled={revision === null || busy} />
      </label>
      <Button
        variant="outline"
        disabled={revision === null || busy || loading || conflict}
        onClick={() => {
          void save()
        }}
      >
        保存 {id}
      </Button>
      <Button variant="ghost" disabled={busy || loading} onClick={retry}>
        重新读取 {id}
      </Button>
      {!loading && readingError ? <p role="alert">{readingError}</p> : null}
      {message ? (
        <p role="status" className="text-sm">
          {message}
        </p>
      ) : null}
    </div>
  )
}

/** JSON textarea editor for a declarative plugin setting slot. */
export const DeclarativeSetting = ({ pluginId, id, scope }: { pluginId: string; id: string; scope: LocalScopeInput }): ReactElement => {
  const controller = useDeclarativeSettingController(pluginId, id, scope)
  return <DeclarativeSettingView pluginId={pluginId} id={id} controller={controller} />
}
