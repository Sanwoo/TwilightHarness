import { isAbsolute } from 'node:path'
import type { SkillSettings, SkillRoot } from '@workspace/shared'
import { parseDto } from '@workspace/shared/common'
import { SkillSettingsSchema } from '@workspace/shared/capabilities'
import { openDurableStore } from '../../storage/durable-store.ts'
import { canonicalWorkspacePath } from '../../resources/workspace/workspace-fs.ts'
import { createFilesystemSkills, type FilesystemSkills } from './filesystem-skills.ts'

export interface SkillSettingsStore {
  filesystem: FilesystemSkills
  view: () => SkillSettings
  save: (revision: number, roots: SkillRoot[], guard: () => void) => Promise<SkillSettings>
  drain: () => Promise<void>
  recover: () => Promise<void>
  close: () => Promise<void>
}

export const openSkillSettings = async (directory: string, freeze: () => void): Promise<SkillSettingsStore> => {
  const store = await openDurableStore({
    directory,
    name: 'skill-roots',
    limit: 262144,
    initial: { revision: 0, roots: [] } as SkillSettings,
    validate: (value) => parseDto(SkillSettingsSchema, value),
    onWriteFailure: freeze,
  })
  const filesystem = createFilesystemSkills(store.read().roots)
  return {
    filesystem,
    view: store.read,
    save: async (revision, roots, guard) => {
      if (new Set(roots.map((root) => root.id)).size !== roots.length) throw new Error('Skill 根标识重复')
      const normalized = roots.map((root): SkillRoot => {
        if (!isAbsolute(root.path) || root.path.includes('\0') || (root.scope === 'workspace') !== !!root.projectId) throw new Error('请选择绝对路径及有效工作区')
        return { ...root, path: canonicalWorkspacePath(root.path, root.path).path }
      })
      const saved = await store.commit(revision, guard, (state) => ({ revision: state.revision + 1, roots: normalized }))
      await filesystem.configure(saved.roots)
      return saved
    },
    drain: store.drain,
    recover: async () => {
      await store.recover()
      await filesystem.configure(store.read().roots)
    },
    close: async () => {
      await filesystem.dispose()
      await store.close()
    },
  }
}
