/**
 * Module: app/profile-controller-lifecycle
 * Responsibility: assemble, activate and detach profile-owned resources under the controller's admission state.
 * Boundary: mutates only controller context and uses the declared profile service lifecycle table.
 */
import { quitOrder } from './lifecycle/registry.ts'
import { reconcileSessionDeletions } from '../sessions/session-delete.ts'
import { quiesceProfile } from './profile-controller-services.ts'
import { bindProfileConfirmation, cancelProfileConfirmation } from './profile-confirmation.ts'
import type { ProfileControllerContext, ProfileServiceTable } from './profile-controller-types.ts'
import type { ProfileResources } from './profile-resources.ts'

/** Assembly creates task/jobs services always and platform-bound tool services only with a process host. */
export const assembleProfile = (context: ProfileControllerContext, services: ProfileServiceTable, resources: ProfileResources): void => {
  services.taskControl.create(resources)
  services.jobs.create(resources)
  if (!context.options.processHost) return
  for (const name of ['mcp', 'processes', 'workflow', 'ptc', 'worktrees', 'forge'] as const) services[name].create(resources)
}

/** Rebuild under the private scope before allowing external work or schedule delivery. */
export const activateProfile = async (context: ProfileControllerContext, services: ProfileServiceTable, resources: ProfileResources): Promise<void> => {
  const scope = { ...resources.scope }
  context.stopped.delete('browser')
  await context.options.restoreBrowser?.(resources, async (): Promise<void> => resources.assertScope(scope))
  context.stopped.delete('runtime')
  context.options.startRuntime()
  context.stopped.delete('task-disconnect')
  await resources.taskControl?.reconnect()
  await context.options.plugins?.attachMcp(resources.mcp)
  await context.options.plugins?.attachSkills(
    async () => {
      const roots = resources.skills.view().roots.filter((root) => root.enabled)
      const projectIds = [...new Set(roots.flatMap((root) => (root.scope === 'workspace' && root.projectId ? [root.projectId] : [])))]
      const names = new Set<string>()
      for (const projectId of [undefined, ...projectIds]) {
        const catalog = await resources.skills.filesystem.catalog(projectId)
        catalog.skills.forEach((skill) => names.add(skill.name))
      }
      return names
    },
    (listener) => resources.skills.filesystem.subscribe(listener),
  )
  services.schedules.create(resources)
  await reconcileSessionDeletions(resources)
  try {
    await Promise.resolve(services.automationApi.create(resources))
  } catch (error: unknown) {
    // Keep the Profile usable when a persisted listener port is unavailable; the view reports running=false.
    console.warn('Automation API listener failed to start:', error instanceof Error ? error.message : 'unknown error')
  }
  if (context.controller) bindProfileConfirmation(context.controller, resources)
  context.stopped.delete('native')
  context.profileState.send({ type: 'activated' })
  if (context.profileState.connection === 'online' && !context.profileState.quitting) resources.schedules?.requestDrive()
}

/** Retire the Runtime generation once while preserving the flag until the halt request settles. */
export const retireProfileRuntime = async (context: ProfileControllerContext): Promise<void> => {
  if (context.stopped.has('runtime')) return
  context.profileState.send({ type: 'retire-runtime', retiring: true })
  try {
    await (context.options.haltRuntime ?? context.options.stopRuntime)()
  } finally {
    context.profileState.send({ type: 'retire-runtime', retiring: false })
  }
  context.stopped.add('runtime')
}

/** Close execution, checkpoint and release all owners before maintenance touches profile files exclusively. */
export const detachProfile = async (context: ProfileControllerContext, services: ProfileServiceTable): Promise<void> => {
  if (!context.current) {
    if (context.profileState.phase !== 'closed') context.profileState.send({ type: 'close-complete' })
    return
  }
  cancelProfileConfirmation(context.current.resources, true)
  if (context.profileState.phase !== 'releasing') {
    context.profileState.send({ type: 'close-start' })
    await quiesceProfile(context, services, 'close')
    if (!context.stopped.has('runtime')) {
      await context.options.stopRuntime()
      context.stopped.add('runtime')
    }
    context.current.storage.freeze()
    await context.current.storage.seal()
    context.profileState.send({ type: 'release-start' })
  }
  await context.options.plugins?.attachMcp(undefined)
  await context.options.plugins?.attachSkills(undefined)
  await context.current.storage.release()
  context.current = undefined
  context.recoveryScope = undefined
  context.stopped.clear()
  context.profileState.send({ type: 'close-complete' })
  context.options.publish({ version: 1, cleared: true })
}

/** Register the controller shutdown entry in the application lifecycle registry. */
export const registerProfileShutdown = (context: ProfileControllerContext, controller: { shutdown: () => Promise<void> }): void => {
  context.options.lifecycle?.register(quitOrder.profileShutdown, 'profile-shutdown', () => controller.shutdown())
}
