/** Draft selection and form state shared by the Skills settings panel. */

import type { SkillSettings } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { createSessionDraft } from '../app/session-draft.ts'

const skillSelection = createSessionDraft<{ projectId: string; editing: string | null; file: string }>()
const skillDrafts = createSessionDraft<{ path: string; scope: 'user' | 'workspace'; projectId: string; revision: number }>()

export type SkillSelection = ReturnType<typeof skillSelection.useDraft>
export type SkillDraft = ReturnType<typeof skillDrafts.useDraft>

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
export const useSkillSettingsDraft = (local: LocalSnapshot | null, settings: SkillSettings | null): SkillDraftState => {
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
