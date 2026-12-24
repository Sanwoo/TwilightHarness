/**
 * Module: renderer/plugins/declarative-setting
 * Responsibility: declarative plugin setting editor with schema forms, JSON fallback and conflict resolution.
 * Boundary: composes the setting controller into schema-driven controls or a textarea JSON editor.
 */
import type { ReactElement } from 'react'
import type { JsonValue } from '@workspace/shared/common'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Textarea } from '@workspace/ui/components/textarea'
import { DraftConflict } from '../app/draft-conflict.tsx'
import { DeclarativeSchemaFields } from './declarative-setting-fields.tsx'
import { useDeclarativeSettingController, type DeclarativeSettingController } from './declarative-setting-state.ts'
import { SettingsStatusLine, SettingsQuietButton } from '../settings/settings-feedback.tsx'

const RawJsonField = ({ pluginId, id, draft, disabled, onChange }: { pluginId: string; id: string; draft: string; disabled: boolean; onChange: (text: string) => void }): ReactElement => {
  const inputId = `plugin-setting-${pluginId}-${id}`
  return (
    <Field className="settings-field">
      <FieldLabel htmlFor={inputId}>{id}</FieldLabel>
      <Textarea
        id={inputId}
        aria-label={`${pluginId} ${id}`}
        value={draft}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        style={{ fontFamily: 'var(--font-mono)', minHeight: 96 }}
      />
    </Field>
  )
}

const SettingActions = ({ id, controller }: { id: string; controller: DeclarativeSettingController }): ReactElement => {
  const { revision, busy, loading, conflict, valid, retry, save, readingError, message } = controller
  return (
    <>
      <div className="settings-form-actions">
        <Button type="button" disabled={revision === null || busy || loading || conflict || !valid} onClick={() => void save()}>
          保存 {id}
        </Button>
        <SettingsQuietButton disabled={busy || loading} onClick={retry}>
          重新读取 {id}
        </SettingsQuietButton>
      </div>
      {!loading && readingError ? <SettingsStatusLine error>{readingError}</SettingsStatusLine> : null}
      {message ? <SettingsStatusLine>{message}</SettingsStatusLine> : null}
    </>
  )
}

const DeclarativeSettingView = ({ pluginId, id, controller }: { pluginId: string; id: string; controller: DeclarativeSettingController }): ReactElement => {
  const { draft, schemaForm, formValues, errors, revision, setDraft, setField, busy, loading, conflict, reload, rebase } = controller
  const disabled = revision === null || busy
  return (
    <div className="settings-declarative">
      {conflict ? (
        <div className="settings-notice">
          <DraftConflict disabled={busy || loading} reload={reload} rebase={rebase} />
        </div>
      ) : null}
      {schemaForm && formValues ? (
        <DeclarativeSchemaFields pluginId={pluginId} id={id} form={schemaForm} values={formValues} errors={errors} disabled={disabled} onChange={setField} />
      ) : (
        <RawJsonField pluginId={pluginId} id={id} draft={draft} disabled={disabled} onChange={setDraft} />
      )}
      <SettingActions id={id} controller={controller} />
    </div>
  )
}

/** Schema-driven editor for a declarative plugin setting slot, with raw JSON fallback for unsupported schemas. */
export const DeclarativeSetting = ({ pluginId, id, scope, schema }: { pluginId: string; id: string; scope: LocalScopeInput; schema: JsonValue | undefined }): ReactElement => {
  const controller = useDeclarativeSettingController(pluginId, id, scope, schema)
  return <DeclarativeSettingView pluginId={pluginId} id={id} controller={controller} />
}
