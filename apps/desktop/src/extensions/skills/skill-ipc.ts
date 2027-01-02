import type { LocalScopeInput } from '@workspace/shared/shell'
import { skillChannels, skillMethods } from '@workspace/shared/capabilities'
import { ipcMain, type BrowserWindow } from 'electron'
import type { ProfileController } from '../../kernel/contracts/controller.ts'
import type { CapabilityResources, PluginRuntime, ProfileScopeResources } from '../../kernel/contracts/profile.ts'
import { createIpcRegistration } from '../../platform/ipc/ipc-registration.ts'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'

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
  const provider = (
    resources: Pick<ProfileScopeResources, 'scope' | 'projectSnapshot'> & Pick<CapabilityResources, 'skills'> & Pick<PluginRuntime, 'trustedSkills'>,
    input: LocalScopeInput & { projectId?: string },
  ): ReturnType<CapabilityResources['skills']['filesystem']['provider']> => {
    if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation || (input.projectId && !resources.projectSnapshot(input.projectId)))
      throw new LocalOperationError('Skill 设置对应的工作区已变化，请刷新后重试。')
    return resources.skills.filesystem.provider(input.projectId ?? '', resources.trustedSkills)
  }
  registration.method(skillMethods.getSkillCatalog, (input) =>
    controller.use(async (resources) => {
      const skills = provider(resources, input)
      if (input.refresh) resources.skills.filesystem.invalidate()
      return skills.observe!()
    }),
  )
  registration.method(skillMethods.readSkill, (input) => controller.use((resources) => provider(resources, input).read('main', input.name, input.file, 'user')))
  return (): void => {
    active = false
    unsubscribe?.()
    registration.dispose()
  }
}
