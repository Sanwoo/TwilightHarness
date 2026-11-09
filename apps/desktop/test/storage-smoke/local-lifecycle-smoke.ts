import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { safeStorage } from 'electron'
import type { LocalNotice, TaskState } from '@workspace/shared'
import { createProfileController } from '../../src/app/profile-controller.ts'
import { openProfileResources, localDirectory, type ProfileResources } from '../../src/app/profile-services.ts'
import { createBuiltinPlugins } from '../../src/app/plugin-runtime.ts'
import { createJobs } from '../../src/jobs/job-host.ts'
import { createSchedules } from '../../src/schedules/schedule-host.ts'
import { smokeSessionPath } from './storage-smoke-journal.ts'

/** Use real stores/controllers; only external Runtime callbacks and failure injection are controlled. */
export const localLifecycleSmoke = async (profile: string): Promise<void> => {
  const identity = { profileId: 'lifecycle', deviceId: 'lifecycle-device' }
  ;['standalone-close', 'seal-close', 'release-retry', 'seal-failure', 'controller-lifecycle', 'controller-seal-failure'].forEach((name): void => {
    mkdirSync(join(profile, name), { recursive: true, mode: 0o700 })
  })
  const open = (name: string): Promise<ProfileResources> => openProfileResources(createBuiltinPlugins(), join(profile, name), identity, safeStorage, process.platform, () => {})
  const createTask = async (resources: ProfileResources): Promise<TaskState> => {
    const project = (await resources.createProject({ ...resources.scope, expectedRevision: resources.revision(), name: 'Lifecycle' })).projects[0]!
    return resources.createTask({ ...resources.scope, expectedRevision: resources.revision(), projectId: project.id })
  }
  for (const standalone of [true, false]) {
    const name = standalone ? 'standalone-close' : 'seal-close'
    const resources = await open(name)
    const task = await createTask(resources)
    resources.jobs = createJobs(resources)
    resources.schedules = createSchedules(resources)
    let jobsClosed = 0
    let schedulesDisposed = 0
    const closeJobs = resources.jobs.close
    const disposeSchedules = resources.schedules.dispose
    resources.jobs.close = async (): Promise<void> => {
      jobsClosed++
      await closeJobs()
    }
    resources.schedules.dispose = async (): Promise<void> => {
      schedulesDisposed++
      await disposeSchedules()
    }
    if (!standalone) await Promise.all([resources.seal(), resources.seal()])
    await Promise.all([resources.close(), resources.close()])
    await resources.close()
    assert.equal(jobsClosed, 1)
    assert.equal(schedulesDisposed, 1)
    assert.throws(() => resources.snapshot())
    const restored = await open(name)
    assert.equal(restored.readTask(task.taskId).phase, 'paused', 'standalone close must seal nonterminal task state')
    assert.equal(restored.readTask(task.taskId).revision, task.revision + 1, 'seal followed by close must not checkpoint twice')
    await restored.close()
  }

  const releasing = await open('release-retry')
  const releasingTask = await createTask(releasing)
  const closeModels = releasing.models.close
  let releaseAttempts = 0
  releasing.models.close = async (): Promise<void> => {
    if (++releaseAttempts === 1) throw new Error('release unavailable')
    await closeModels()
  }
  await assert.rejects(releasing.close(), /release unavailable/)
  assert.throws(() => releasing.snapshot())
  await releasing.close()
  assert.equal(releaseAttempts, 2)
  const released = await open('release-retry')
  assert.equal(released.readTask(releasingTask.taskId).revision, releasingTask.revision + 1)
  await released.close()

  const failing = await open('seal-failure')
  const task = await createTask(failing)
  const path = smokeSessionPath(localDirectory(join(profile, 'seal-failure'), identity), task)
  const original = readFileSync(path)
  renameSync(path, `${path}.saved`)
  mkdirSync(path)
  await assert.rejects(failing.close())
  assert.throws(() => failing.snapshot(), 'a failed seal must leave its scope frozen')
  await assert.rejects(open('seal-failure'), 'a failed seal must retain store ownership')
  rmSync(path, { recursive: true })
  renameSync(`${path}.saved`, path)
  assert.deepEqual(readFileSync(path), original)
  await failing.recover({ ...failing.scope })
  await failing.close()
  const recovered = await open('seal-failure')
  assert.equal(recovered.readTask(task.taskId).phase, 'paused')
  await recovered.close()

  const notices: LocalNotice[] = []
  const order: string[] = []
  let resources: ProfileResources | undefined
  let failCheckpoint = true
  const controller = createProfileController({
    ...createBuiltinPlugins(),
    userData: join(profile, 'controller-lifecycle'),
    identity,
    crypto: safeStorage,
    platform: process.platform,
    publish: (notice): void => {
      notices.push(notice)
    },
    startRuntime: (): void => {},
    haltRuntime: async (): Promise<void> => {
      order.push('halt')
    },
    resetRuntime: async (): Promise<void> => {
      order.push('reset')
    },
    closeBrowser: async (): Promise<void> => {
      order.push('browser')
    },
    stopRuntime: async (): Promise<void> => {
      order.push('checkpoint')
      if (failCheckpoint) throw new Error('checkpoint unavailable')
      // The Runtime still has write authority until its final checkpoint has been acknowledged.
      await resources!.savePreferences({
        ...resources!.scope,
        expectedRevision: resources!.loadPreferences(resources!.scope).revision,
        preferences: resources!.loadPreferences(resources!.scope).preferences,
      })
    },
  })
  await controller.use((opened): void => {
    resources = opened
  })
  const current = resources!
  const taskControl = current.taskControl!
  const disconnect = taskControl.disconnect
  const reconnect = taskControl.reconnect
  const closeTaskControl = taskControl.close
  taskControl.disconnect = async (): Promise<void> => {
    order.push('disconnect')
    await disconnect()
  }
  taskControl.reconnect = async () => {
    order.push('reconnect')
    return reconnect()
  }
  taskControl.close = async (): Promise<void> => {
    order.push('task-close')
    await closeTaskControl()
  }
  await controller.recover({ ...current.scope })
  assert.equal(current.taskControl, taskControl)
  assert.deepEqual(
    order.filter((value) => ['disconnect', 'halt', 'reset', 'reconnect', 'task-close'].includes(value)),
    ['disconnect', 'halt', 'reset', 'reconnect'],
  )
  await controller.disconnect()
  await controller.use(async (opened): Promise<void> => {
    await opened.taskControl!.reconnect()
  })
  order.length = 0
  let jobsClosed = 0
  const closeJobs = current.jobs!.close
  current.jobs!.close = async (): Promise<void> => {
    jobsClosed++
    order.push('jobs')
    await closeJobs()
  }
  const seal = current.seal
  current.seal = async (): Promise<void> => {
    order.push('seal')
    await seal()
  }
  await assert.rejects(controller.shutdown(), /checkpoint unavailable/)
  assert.equal(
    notices.some((notice) => 'cleared' in notice),
    false,
  )
  await assert.rejects(
    controller.use(() => {}),
    /lifecycle/,
  )
  failCheckpoint = false
  await controller.shutdown()
  assert.equal(jobsClosed, 1, 'retry must reuse successful service stop stages')
  assert.equal(order.filter((value) => value === 'task-close').length, 1)
  assert.ok(order.indexOf('jobs') < order.indexOf('checkpoint'))
  assert.ok(order.lastIndexOf('checkpoint') < order.indexOf('seal'))
  assert.equal(notices.filter((notice) => 'cleared' in notice).length, 1)

  const sealNotices: LocalNotice[] = []
  let blockSeal: (() => void) | undefined
  const sealController = createProfileController({
    ...createBuiltinPlugins(),
    userData: join(profile, 'controller-seal-failure'),
    identity,
    crypto: safeStorage,
    platform: process.platform,
    publish: (notice): void => {
      sealNotices.push(notice)
    },
    startRuntime: (): void => {},
    stopRuntime: async (): Promise<void> => {
      blockSeal?.()
    },
  })
  const owned = await sealController.use(async (opened) => ({ resources: opened, task: await createTask(opened) }))
  const sealedPath = smokeSessionPath(localDirectory(join(profile, 'controller-seal-failure'), identity), owned.task)
  const oldControl = owned.resources.taskControl
  blockSeal = (): void => {
    renameSync(sealedPath, `${sealedPath}.saved`)
    mkdirSync(sealedPath)
  }
  await assert.rejects(sealController.shutdown())
  assert.equal(
    sealNotices.some((notice) => 'cleared' in notice),
    false,
  )
  await assert.rejects(sealController.use(() => {}))
  rmSync(sealedPath, { recursive: true })
  renameSync(`${sealedPath}.saved`, sealedPath)
  blockSeal = undefined
  await sealController.recover({ ...owned.resources.scope })
  assert.notEqual(owned.resources.taskControl, oldControl, 'recovery must replace control permanently closed by a failed shutdown')
  await sealController.shutdown()
  assert.equal(sealNotices.filter((notice) => 'cleared' in notice).length, 1)
}
