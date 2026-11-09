import { ipcMain, type BrowserWindow } from 'electron'
import { skillChannels, SkillCatalogInput, SkillReadInput, type LocalScopeInput } from '@workspace/shared'
import { createIpcRegistration } from '../ipc/ipc-registration.ts'
import type { ProfileController } from '../app/profile-controller.ts'
import type { ProfileResources } from '../app/profile-services.ts'

export const registerSkillIpc = (controller: ProfileController, window: BrowserWindow, url: string): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  let active = true
  let unsubscribe: (() => void) | undefined
  void controller
    .use((resources): void => {
      if (!active) return
      unsubscribe = resources.skills.filesystem.subscribe(() => {
        if (active && !window.isDestroyed()) window.webContents.send(skillChannels.changed)
      })
    })
    .catch((): void => {})
  const provider = (resources: ProfileResources, input: LocalScopeInput & { projectId?: string }): ReturnType<ProfileResources['skills']['filesystem']['provider']> => {
    if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation || (input.projectId && !resources.projectSnapshot(input.projectId)))
      throw new Error('Skill scope expired')
    return resources.skills.filesystem.provider(input.projectId ?? '', resources.trustedSkills)
  }
  registration.input(skillChannels.catalog, SkillCatalogInput, (input) =>
    controller.use(async (resources) => {
      const skills = provider(resources, input)
      if (input.refresh) resources.skills.filesystem.invalidate()
      return skills.observe!()
    }),
  )
  registration.input(skillChannels.read, SkillReadInput, (input) => controller.use((resources) => provider(resources, input).read('main', input.name, input.file, 'user')))
  return (): void => {
    active = false
    unsubscribe?.()
    registration.dispose()
  }
}
