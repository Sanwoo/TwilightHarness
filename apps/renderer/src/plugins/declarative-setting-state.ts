/**
 * Module: renderer/plugins/declarative-setting-state
 * Responsibility: declarative plugin setting draft, bridge read synchronization and save controller.
 * Boundary: owns plugin slot reads/writes and conflict state; settings views stay in declarative-setting.
 */
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { JsonValue } from '@workspace/shared/common'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { createSessionDraft } from '../app/session-draft.ts'
import { desktopClient } from '../app/clients/plugins.ts'
import { settleAsync } from '../app/async-result.ts'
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
      .readBuiltinSetting({ ...scope, id: id as 'browser' | 'skills' | 'ptc' })
      .then((value) => {
        if (!active) return
        setSaved(parseSettingSnapshot(value))
        setReading({ key: request, error: '' })
      })
      .catch((error: unknown) => {
        if (active) setReading({ key: request, error: ipcErrorMessage(error, '读取插件设置失败，请重试。') })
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
  const parsedForm = parseDeclarativeSchemaForm(schema)
  const { saved, accept, loading, readingError, setAttempt } = useDeclarativeSnapshot(pluginId, id, scope)
  const schemaForm = activeSchemaForm(parsedForm, saved.value)
  const baseFormValues = schemaForm ? schemaFormValues(schemaForm, saved.value ?? undefined) : null
  const editor = declarativeDrafts.useDraft(scope, JSON.stringify([pluginId, id]), {
    text: saved.text,
    revision: saved.revision,
    form: baseFormValues,
  })
  const { text: draft, revision } = editor.value
  const formValues = baseFormValues ? { ...baseFormValues, ...(editor.value.form ?? {}) } : null
  const validation = schemaForm && formValues ? validateSchemaForm(schemaForm, formValues) : null
  const errors = validation?.errors ?? emptyErrors
  const valid = schemaForm ? validation !== null && validation.value !== null : true
  const [busy, setBusy] = useState(false)
  const feedbackId = `declarative-setting-${pluginId}-${id}`
  const conflict = editor.edited && saved.revision !== null && revision !== saved.revision
  const setDraft = (text: string): void => editor.change({ text })
  const setField = (key: string, value: SchemaFormValue): void => {
    if (!schemaForm) return
    editor.change((current) => ({ form: { ...(current.form ?? baseFormValues ?? {}), [key]: value } }))
  }
  const save = async (): Promise<void> => {
    if (revision === null || !valid) return
    const payload = draftPayload(draft, schemaForm, formValues)
    if (payload === undefined) {
      toast.error('请输入合法的 JSON 设置。', { id: feedbackId })
      return
    }
    setBusy(true)
    const outcome = await settleAsync(() => desktopClient.writeBuiltinSetting({ ...scope, id: id as 'browser' | 'skills' | 'ptc', expectedRevision: revision, value: payload }))
    setBusy(false)
    if (outcome.ok) {
      accept(outcome.value)
      editor.reset(editor.value)
      toast.success('插件设置已保存。', { id: feedbackId })
    } else {
      toast.error(ipcErrorMessage(outcome.error, '插件设置保存失败，请重试。'), { id: feedbackId })
      setAttempt((value) => value + 1)
    }
  }
  const retry = (): void => setAttempt((value) => value + 1)
  const reload = (): void => editor.reset()
  const rebase = (): void => {
    if (saved.revision !== null) editor.change({ revision: saved.revision })
  }
  return { draft, schemaForm, formValues, errors, revision, setDraft, setField, busy, loading, conflict, readingError, valid, retry, reload, rebase, save }
}
