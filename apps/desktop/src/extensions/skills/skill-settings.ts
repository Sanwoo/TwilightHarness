import type { SkillSettings, SkillRoot } from '@workspace/shared'
import { parseDto } from '@workspace/shared/common'
import { SkillSettingsSchema } from '@workspace/shared/capabilities'
import { openDurableStore } from '../../storage/durable-store.ts'
import { createFilesystemSkills, type FilesystemSkills } from './filesystem-skills.ts'
import { normalizeSkillRoots } from './skill-paths.ts'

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
      const normalized = normalizeSkillRoots(roots)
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
