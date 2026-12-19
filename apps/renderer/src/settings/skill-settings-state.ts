/** Draft, catalog synchronization and save actions for the Skills settings panel. */

import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { SkillSettings, SkillRoot } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
import type { BuiltinPluginBridge } from '../plugins/builtin-plugin-types.ts'
import { createSessionDraft } from '../app/session-draft.ts'
import { useLocalView } from '../app/local-state.ts'
import type { Catalog, Loaded } from './skill-settings-types.ts'
import { desktopClient, getDesktopBridge } from '../app/clients/settings.ts'

const skillSelection = createSessionDraft<{ projectId: string; editing: string | null; file: string }>()
const skillDrafts = createSessionDraft<{ path: string; scope: 'user' | 'workspace'; projectId: string; revision: number }>()

type SkillSelection = ReturnType<typeof skillSelection.useDraft>
type SkillDraft = ReturnType<typeof skillDrafts.useDraft>

interface SkillDraftState {
  selection: SkillSelection
  draft: SkillDraft
  editing: string | null
  file: string
  path: string
  scope: 'user' | 'workspace'
  projectId: string
  conflict: boolean
  setProjectId: (projectId: string) => void
  setPath: (path: string) => void
  setScope: (scope: 'user' | 'workspace') => void
  setFile: (file: string) => void
}

/** Select the active Skills root and maintain its editable draft. */
const useSkillSettingsDraft = (local: LocalSnapshot | null, settings: SkillSettings | null): SkillDraftState => {
  const selection = skillSelection.useDraft(local, 'selection', { projectId: '', editing: null, file: '' })
  const { editing, file } = selection.value
  const root = settings?.roots.find((entry) => entry.id === editing)
  const draft = skillDrafts.useDraft(local, JSON.stringify(editing), {
    path: root?.path ?? '',
    scope: root?.scope ?? 'user',
    projectId: root?.projectId ?? selection.value.projectId,
    revision: settings?.revision ?? 0,
  })
  const { path, scope } = draft.value
  const projectId = scope === 'workspace' ? draft.value.projectId : selection.value.projectId
  const conflict = draft.edited && !!settings && draft.value.revision !== settings.revision
  const setProjectId = (projectId: string): void => {
    selection.change({ projectId })
    if (scope === 'workspace') draft.change({ projectId })
  }
  const setPath = (path: string): void => draft.change({ path })
  const setScope = (scope: 'user' | 'workspace'): void => draft.change({ scope, projectId: selection.value.projectId })
  const setFile = (file: string): void => selection.change({ file })
  return { selection, draft, editing, file, path, scope, projectId, conflict, setProjectId, setPath, setScope, setFile }
}

interface SkillSyncOptions {
  bridge: BuiltinPluginBridge
  scopeId: string | undefined
  generation: string | undefined
  projectId: string
  catalogKey: string
  sequenceRef: MutableRefObject<{ value: number }>
  setLoadedKey: (key: string) => void
  setSettings: (value: SkillSettings) => void
  setCatalog: (value: Catalog) => void
  setFailure: (value: { key: string; message: string } | null) => void
}

/** Read settings and catalog on scope changes, then debounce filesystem change notifications. */
const useSkillSettingsSync = ({ bridge, scopeId, generation, projectId, catalogKey, sequenceRef, setLoadedKey, setSettings, setCatalog, setFailure }: SkillSyncOptions): void => {
  useEffect((): (() => void) | undefined => {
    if (!scopeId || !generation || !getDesktopBridge()) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const reads = sequenceRef.current
    const refresh = (): void => {
      const request = ++reads.value
      void Promise.all([bridge.readSetting('skills'), desktopClient.getSkillCatalog({ scopeId, generation, ...(projectId ? { projectId } : {}) })])
        .then(([value, catalog]) => {
          if (active && reads.value === request) {
            setLoadedKey(catalogKey)
            setSettings(value)
            setCatalog(catalog)
            setFailure(null)
          }
        })
        .catch((): void => {
          if (active && reads.value === request) setFailure({ key: catalogKey, message: 'Skills 读取失败，请刷新重试。' })
        })
    }
    refresh()
    const unsubscribe = desktopClient.onSkillsChanged((): void => {
      clearTimeout(timer)
      timer = setTimeout(refresh, 250)
    })
    return (): void => {
      active = false
      reads.value++
      clearTimeout(timer)
      unsubscribe()
    }
  }, [bridge, scopeId, generation, projectId, catalogKey, sequenceRef, setLoadedKey, setSettings, setCatalog, setFailure])
}

interface SkillLoadOptions {
  local: LocalSnapshot | null
  projectId: string
  catalogKey: string
  bridge: BuiltinPluginBridge
  sequenceRef: MutableRefObject<{ value: number }>
  setBusy: (busy: boolean) => void
  setError: (error: string) => void
  setFailure: (value: { key: string; message: string } | null) => void
  setLoadedKey: (key: string) => void
  setSettings: (value: SkillSettings) => void
  setCatalog: (value: Catalog) => void
  setLoadedFile: (value: { key: string; file: Loaded } | null) => void
  setFile: (file: string) => void
}

/** Refresh the catalog with explicit disk revalidation and load one skill for preview. */
const useSkillSettingsLoadActions = ({
  local,
  projectId,
  catalogKey,
  bridge,
  sequenceRef,
  setBusy,
  setError,
  setFailure,
  setLoadedKey,
  setSettings,
  setCatalog,
  setLoadedFile,
  setFile,
}: SkillLoadOptions) => {
  const refresh = async (): Promise<void> => {
    if (!local) return
    setBusy(true)
    setFailure(null)
    const request = ++sequenceRef.current.value
    try {
      const [value, next] = await Promise.all([
        bridge.readSetting('skills'),
        desktopClient.getSkillCatalog({ scopeId: local.scopeId, generation: local.generation, ...(projectId ? { projectId } : {}), refresh: true }),
      ])
      if (sequenceRef.current.value !== request) return
      setLoadedKey(catalogKey)
      setSettings(value)
      setCatalog(next)
    } catch {
      if (sequenceRef.current.value === request) setFailure({ key: catalogKey, message: 'Skills 刷新失败，请检查根设置后重试。' })
    } finally {
      setBusy(false)
    }
  }
  const read = async (name: string, file?: string): Promise<void> => {
    if (!local) return
    setBusy(true)
    setError('')
    try {
      setLoadedFile({
        key: catalogKey,
        file: await desktopClient.readSkill({ scopeId: local.scopeId, generation: local.generation, ...(projectId ? { projectId } : {}), name, ...(file ? { file } : {}) }),
      })
      setFile('')
    } catch {
      setError('Skill 已变化、不可用或引用超出授权范围，请刷新目录。')
    } finally {
      setBusy(false)
    }
  }
  return { refresh, read }
}

interface SkillSaveOptions {
  settings: SkillSettings | null
  bridge: BuiltinPluginBridge
  setSettings: (value: SkillSettings) => void
  setBusy: (busy: boolean) => void
  setError: (error: string) => void
  draft: SkillDraft
  selection: SkillSelection
  editing: string | null
  path: string
  scope: 'user' | 'workspace'
  projectId: string
  conflict: boolean
  setLoadedFile: (value: { key: string; file: Loaded } | null) => void
}

/** Persist root changes and submit the current root form against the draft revision. */
const useSkillSettingsSaveActions = ({ settings, bridge, setSettings, setBusy, setError, draft, selection, editing, path, scope, projectId, conflict, setLoadedFile }: SkillSaveOptions) => {
  const save = async (roots: SkillRoot[], revision = settings?.revision): Promise<boolean> => {
    if (revision === undefined) return false
    setBusy(true)
    setError('')
    try {
      setSettings(await bridge.writeSetting('skills', revision, roots))
      return true
    } catch {
      setError('根设置未保存，请刷新后重试。路径必须为绝对路径，工作区须已选择。')
      return false
    } finally {
      setBusy(false)
    }
  }
  const submitRoot = (): void => {
    if (!settings || conflict) return
    const root: SkillRoot = {
      id: editing ?? crypto.randomUUID(),
      path,
      scope,
      ...(scope === 'workspace' ? { projectId } : {}),
      enabled: settings?.roots.find((entry) => entry.id === editing)?.enabled ?? true,
    }
    void save(editing ? settings.roots.map((entry) => (entry.id === editing ? root : entry)) : [...settings.roots, root], draft.value.revision).then((accepted) => {
      if (!accepted) return
      draft.reset(draft.value)
      selection.change({ editing: null })
      setLoadedFile(null)
    })
  }
  return { save, submitRoot }
}

interface SkillRootActionOptions {
  settings: SkillSettings | null
  save: (roots: SkillRoot[], revision?: number) => Promise<boolean>
  draft: SkillDraft
  selection: SkillSelection
  editing: string | null
}

/** Root-list mutations, edit selection and edit-cancellation behavior. */
const useSkillRootActions = ({ settings, save, draft, selection, editing }: SkillRootActionOptions) => {
  const toggleRoot = (rootId: string, enabled: boolean): void => {
    if (settings) void save(settings.roots.map((entry) => (entry.id === rootId ? { ...entry, enabled } : entry)))
  }
  const editRoot = (root: SkillRoot): void => {
    selection.change({ editing: root.id, projectId: root.projectId ?? selection.value.projectId })
  }
  const cancelEdit = (): void => {
    draft.reset()
    selection.change({ editing: null })
  }
  const removeRoot = (rootId: string): void => {
    if (!settings) return
    void save(settings.roots.filter((entry) => entry.id !== rootId)).then((accepted) => {
      if (!accepted || editing !== rootId) return
      draft.reset(draft.value)
      selection.change({ editing: null })
    })
  }
  return { toggleRoot, editRoot, cancelEdit, removeRoot }
}

/** Compose local scope, loaded settings, drafts, sync effects and root actions. */
export const useSkillSettingsController = (bridge: BuiltinPluginBridge) => {
  const local = useLocalView((state) => state.snapshot)
  const [settings, setSettings] = useState<SkillSettings | null>(null)
  const [savedCatalog, setCatalog] = useState<Catalog | null>(null)
  const draft = useSkillSettingsDraft(local, settings)
  const [loadedFile, setLoadedFile] = useState<{ key: string; file: Loaded } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null)
  const scopeId = local?.scopeId
  const generation = local?.generation
  const sequenceRef = useRef({ value: 0 })
  const catalogKey = JSON.stringify([scopeId, generation, draft.projectId])
  const loaded = loadedFile?.key === catalogKey ? loadedFile.file : null
  const readError = failure?.key === catalogKey ? failure.message : ''
  const [loadedKey, setLoadedKey] = useState('')
  const catalog = loadedKey === catalogKey ? savedCatalog : null
  useSkillSettingsSync({ bridge, scopeId, generation, projectId: draft.projectId, catalogKey, sequenceRef, setLoadedKey, setSettings, setCatalog, setFailure })
  const load = useSkillSettingsLoadActions({
    local,
    projectId: draft.projectId,
    catalogKey,
    bridge,
    sequenceRef,
    setBusy,
    setError,
    setFailure,
    setLoadedKey,
    setSettings,
    setCatalog,
    setLoadedFile,
    setFile: draft.setFile,
  })
  const saveActions = useSkillSettingsSaveActions({
    settings,
    bridge,
    setSettings,
    setBusy,
    setError,
    draft: draft.draft,
    selection: draft.selection,
    editing: draft.editing,
    path: draft.path,
    scope: draft.scope,
    projectId: draft.projectId,
    conflict: draft.conflict,
    setLoadedFile,
  })
  const rootActions = useSkillRootActions({ settings, save: saveActions.save, draft: draft.draft, selection: draft.selection, editing: draft.editing })
  return { local, scopeId, generation, settings, loaded, readError, catalog, busy, error, setLoadedFile, ...draft, ...load, ...saveActions, ...rootActions }
}
