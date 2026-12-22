/**
 * Module: renderer/plugins/declarative-setting
 * Responsibility: declarative plugin setting editor with conflict resolution and retry controls.
 * Boundary: composes the setting controller into a textarea-based JSON editor.
 */
import type { ReactElement } from 'react'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Textarea } from '@workspace/ui/components/textarea'
import { DraftConflict } from '../app/draft-conflict.tsx'
import { useDeclarativeSettingController, type DeclarativeSettingController } from './declarative-setting-state.ts'

const DeclarativeSettingView = ({ pluginId, id, controller }: { pluginId: string; id: string; controller: DeclarativeSettingController }): ReactElement => {
  const { draft, revision, setDraft, busy, message, loading, conflict, readingError, retry, reload, rebase, save } = controller
  const inputId = `plugin-setting-${pluginId}-${id}`
  return (
    <div className="settings-declarative">
      {conflict ? (
        <div className="settings-notice">
          <DraftConflict disabled={busy || loading} reload={reload} rebase={rebase} />
        </div>
      ) : null}
      <Field className="settings-field">
        <FieldLabel htmlFor={inputId}>{id}</FieldLabel>
        <Textarea
          id={inputId}
          aria-label={`${pluginId} ${id}`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          disabled={revision === null || busy}
          style={{ fontFamily: 'var(--font-mono)', minHeight: 96 }}
        />
      </Field>
      <div className="settings-form-actions">
        <Button
          type="button"
          disabled={revision === null || busy || loading || conflict}
          onClick={() => {
            void save()
          }}
        >
          保存 {id}
        </Button>
        <Button type="button" variant="ghost" className="settings-quiet-action" disabled={busy || loading} onClick={retry}>
          重新读取 {id}
        </Button>
      </div>
      {!loading && readingError ? (
        <p role="alert" className="settings-status-line is-error">
          {readingError}
        </p>
      ) : null}
      {message ? (
        <p role="status" className="settings-status-line">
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
