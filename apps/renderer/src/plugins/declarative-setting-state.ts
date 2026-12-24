/**
 * Module: renderer/plugins/declarative-setting-state
 * Responsibility: declarative plugin setting draft, bridge read synchronization and save controller.
 * Boundary: owns plugin slot reads/writes and conflict state; settings views stay in declarative-setting.
 */
import { useEffect, useMemo, useState } from 'react'
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { JsonValue } from '@workspace/shared/common'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { createSessionDraft } from '../app/session-draft.ts'
import { desktopClient } from '../app/clients/plugins.ts'
import {
  parseDeclarativeSchemaForm,
  schemaFormAcceptsValue,
  schemaFormValues,
  validateSchemaForm,
  type DeclarativeSchemaForm,
  type SchemaFormValue,
  type SchemaFormValues,
} from './declarative-schema.ts'

/** Draft, conflict and save state for one declarative plugin settings slot. */
export interface DeclarativeSettingController {
  draft: string
  schemaForm: DeclarativeSchemaForm | null
  formValues: SchemaFormValues | null
  errors: Map<string, string>
  revision: number | null
  setDraft: (text: string) => void
  setField: (key: string, value: SchemaFormValue) => void
  busy: boolean
  message: string
  loading: boolean
  conflict: boolean
  readingError: string
  valid: boolean
  retry: () => void
  reload: () => void
  rebase: () => void
  save: () => Promise<void>
}

interface DeclarativeSnapshot {
  text: string
  value: JsonValue | null
  revision: number | null
}

const declarativeDrafts = createSessionDraft<{ text: string; revision: number | null; form: SchemaFormValues | null }>()
const emptyErrors = new Map<string, string>()
const activeSchemaForm = (form: DeclarativeSchemaForm | null, value: JsonValue | null | undefined): DeclarativeSchemaForm | null => (form && schemaFormAcceptsValue(form, value) ? form : null)

const parseSettingSnapshot = (value: unknown): DeclarativeSnapshot => {
  if (!value || typeof value !== 'object' || !('revision' in value) || typeof value.revision !== 'number' || !('value' in value)) throw new Error('设置需返回 revision 和 value')
  const raw = (value as { value: unknown }).value as JsonValue
  return { text: JSON.stringify(raw, null, 2) ?? 'null', value: raw, revision: value.revision }
}

const useDeclarativeSnapshot = (pluginId: string, id: string, scope: LocalScopeInput) => {
  const [saved, setSaved] = useState<DeclarativeSnapshot>({ text: '', value: null, revision: null })
  const [attempt, setAttempt] = useState(0)
  const [reading, setReading] = useState({ key: '', error: '' })
  const request = JSON.stringify([scope.scopeId, scope.generation, pluginId, id, attempt])
  const loading = reading.key !== request
  useEffect(() => {
    let active = true
    void desktopClient
      .readPluginSlot({ ...scope, pluginId, slot: 'settings', id })
      .then((value) => {
        if (!active) return
        setSaved(parseSettingSnapshot(value))
        setReading({ key: request, error: '' })
      })
      .catch((error: unknown) => {
        if (active) setReading({ key: request, error: String(error) })
      })
    return () => {
      active = false
    }
  }, [scope, pluginId, id, request])
  return { saved, accept: (value: unknown): void => setSaved(parseSettingSnapshot(value)), loading, readingError: reading.error, setAttempt }
}

const draftPayload = (draft: string, schemaForm: DeclarativeSchemaForm | null, formValues: SchemaFormValues | null): JsonValue | undefined => {
  if (schemaForm && formValues) {
    const validated = validateSchemaForm(schemaForm, formValues)
    return validated.errors.size ? undefined : (validated.value ?? undefined)
  }
  try {
    return JSON.parse(draft) as JsonValue
  } catch {
    return undefined
  }
}

/** Synchronize a declarative plugin setting draft with the main process revision. */
export const useDeclarativeSettingController = (pluginId: string, id: string, scope: LocalScopeInput, schema: JsonValue | undefined): DeclarativeSettingController => {
  const parsedForm = useMemo(() => parseDeclarativeSchemaForm(schema), [schema])
  const { saved, accept, loading, readingError, setAttempt } = useDeclarativeSnapshot(pluginId, id, scope)
  const schemaForm = activeSchemaForm(parsedForm, saved.value)
  const editor = declarativeDrafts.useDraft(scope, JSON.stringify([pluginId, id]), {
    text: saved.text,
    revision: saved.revision,
    form: schemaForm ? schemaFormValues(schemaForm, saved.value ?? undefined) : null,
  })
  const { text: draft, revision } = editor.value
  const formValues = schemaForm ? { ...schemaFormValues(schemaForm, saved.value ?? undefined), ...(editor.value.form ?? {}) } : null
  const validation = schemaForm && formValues ? validateSchemaForm(schemaForm, formValues) : null
  const errors = validation?.errors ?? emptyErrors
  const valid = schemaForm ? validation !== null && validation.value !== null && validation.errors.size === 0 : true
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const conflict = editor.edited && saved.revision !== null && revision !== saved.revision
  const setDraft = (text: string): void => editor.change({ text })
  const setField = (key: string, value: SchemaFormValue): void => {
    if (!schemaForm) return
    editor.change((current) => ({ form: { ...(current.form ?? schemaFormValues(schemaForm, saved.value ?? undefined)), [key]: value } }))
  }
  const save = async (): Promise<void> => {
    if (revision === null || !valid) return
    const payload = draftPayload(draft, schemaForm, formValues)
    if (payload === undefined) {
      setMessage('请输入合法的 JSON 设置。')
      return
    }
    setBusy(true)
    setMessage('')
    try {
      accept(await desktopClient.writePluginSetting({ ...scope, pluginId, id, expectedRevision: revision, value: payload }))
      editor.reset(editor.value)
      setMessage('已保存')
    } catch (error: unknown) {
      setMessage(ipcErrorMessage(error, '设置保存失败'))
      setAttempt((value) => value + 1)
    } finally {
      setBusy(false)
    }
  }
  const retry = (): void => setAttempt((value) => value + 1)
  const reload = (): void => editor.reset()
  const rebase = (): void => {
    if (saved.revision !== null) editor.change({ revision: saved.revision })
  }
  return { draft, schemaForm, formValues, errors, revision, setDraft, setField, busy, message, loading, conflict, readingError, valid, retry, reload, rebase, save }
}
