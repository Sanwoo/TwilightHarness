import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { TrustedConfirmation, TrustedConfirmationRequest } from '../src/kernel/policy/index.ts'
import { initializeProfile } from '../src/profile/directory.ts'
import { openProfileResources, type ProfileResources } from '../src/app/profile-resources.ts'
import { createBuiltinPlugins } from '../src/app/plugin-runtime.ts'
import { createProfileController } from '../src/app/profile-controller.ts'
import { registerProfileConfirmation } from '../src/app/profile-confirmation.ts'
import { createFakeWindow, loadMainIpcBundle } from './fixtures/authorization.ts'

interface DialogBox {
  message?: string
  detail?: string
  buttons?: string[]
  defaultId?: number
  cancelId?: number
  signal?: AbortSignal
}

interface DialogControl {
  box: DialogBox
  respond: (response: number) => void
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

const createMainConfirmation = async (): Promise<{
  dialogs: DialogControl[]
  trustedFor: (parent: unknown) => TrustedConfirmation
}> => {
  const dialogs: DialogControl[] = []
  const module = await loadMainIpcBundle('app/trusted-confirmation.ts', {
    dialog: {
      showMessageBox: async (_parent: unknown, box: DialogBox): Promise<{ response: number }> => {
        const gate = Promise.withResolvers<{ response: number }>()
        dialogs.push({ box, respond: (response) => gate.resolve({ response }) })
        return new Promise<{ response: number }>((resolve, reject) => {
          const onAbort = (): void => reject(new Error('dialog aborted'))
          box.signal?.addEventListener('abort', onAbort, { once: true })
          void gate.promise.then((value): void => {
            box.signal?.removeEventListener('abort', onAbort)
            resolve(value)
          })
        })
      },
    },
  })
  const createTrustedConfirmation = module.createTrustedConfirmation as (getWindow: () => unknown) => TrustedConfirmation
  return { dialogs, trustedFor: (parent) => createTrustedConfirmation(() => parent) }
}

const createTestWindow = (url = 'file:///app/index.html') => {
  const fake = createFakeWindow(url)
  const state = { windowDestroyed: false, contentsDestroyed: false, url }
  fake.window.isDestroyed = (): boolean => state.windowDestroyed
  fake.window.webContents.isDestroyed = (): boolean => state.contentsDestroyed
  fake.window.webContents.getURL = (): string => state.url
  const window = Object.assign(fake.window, {
    isMinimized: (): boolean => false,
    isVisible: (): boolean => true,
    show: (): void => {},
    restore: (): void => {},
    focus: (): void => {},
  })
  return { ...fake, window, state }
}

const controllerFor = (resources: ProfileResources) => ({
  use: <T>(operation: (value: ProfileResources) => T | Promise<T>): Promise<T> => Promise.resolve(operation(resources)),
})

const testCrypto = {
  isAsyncEncryptionAvailable: async (): Promise<boolean> => false,
  getSelectedStorageBackend: (): string => 'basic_text',
  encryptStringAsync: async (): Promise<never> => {
    throw new Error('Confirmation tests do not encrypt credentials')
  },
  decryptStringAsync: async (): Promise<never> => {
    throw new Error('Confirmation tests do not decrypt credentials')
  },
}

const openTestProfile = async (context: TestContext, name: string) => {
  const directory = await mkdtemp(join(tmpdir(), `TwilightHarness-profile-confirmation-${name}-`))
  const identity = { profileId: `confirmation-${name}`, deviceId: 'device' }
  initializeProfile(directory, identity)
  const opened = await openProfileResources(createBuiltinPlugins(), directory, identity, testCrypto, 'linux', (): void => {})
  context.after(async (): Promise<void> => {
    await opened.storage.release()
    await rm(directory, { recursive: true, force: true })
  })
  return opened
}

const openControllerProfile = async (context: TestContext, name: string) => {
  const directory = await mkdtemp(join(tmpdir(), `TwilightHarness-profile-confirmation-${name}-`))
  const identity = { profileId: `confirmation-${name}`, deviceId: 'device' }
  initializeProfile(directory, identity)
  const controller = createProfileController({
    ...createBuiltinPlugins(),
    userData: directory,
    identity,
    crypto: testCrypto,
    platform: 'linux',
    stopRuntime: async (): Promise<void> => {},
    startRuntime: (): void => {},
    publish: (): void => {},
    allowFakeModel: true,
  })
  context.after(async (): Promise<void> => {
    await controller.shutdown().catch((): void => {})
    await rm(directory, { recursive: true, force: true })
  })
  return controller
}

const request = (message: string): TrustedConfirmationRequest => ({
  kind: 'schedule-automation',
  title: '确认日程',
  message,
  detail: 'detail',
  confirmLabel: '确认',
  cancelLabel: '取消',
})

const ask = async (confirmation: NonNullable<ProfileResources['confirmation']>, main: { dialogs: DialogControl[] }, message: string, response: number): Promise<boolean> => {
  const pending = confirmation.confirm(request(message))
  await tick()
  assert.equal(main.dialogs.at(-1)?.box.message, message)
  main.dialogs.at(-1)?.respond(response)
  return pending
}

test('Profile confirmation fails closed without a live surface and routes decisions through main confirmation', async (context: TestContext): Promise<void> => {
  const opened = await openTestProfile(context, 'routing')
  const confirmation = opened.resources.confirmation
  assert.ok(confirmation)
  assert.equal(confirmation.available(), false)
  assert.equal(await confirmation.confirm(request('unattached')), false)

  const main = await createMainConfirmation()
  const fake = createTestWindow()
  const dispose = registerProfileConfirmation(controllerFor(opened.resources), fake.window as never, fake.state.url, main.trustedFor(fake.window))
  try {
    assert.equal(confirmation.available(), true)
    const allowed = confirmation.confirm(request('allow-once'))
    await tick()
    assert.equal(main.dialogs.length, 1)
    assert.equal(main.dialogs[0]?.box.message, 'allow-once')
    assert.equal(main.dialogs[0]?.box.buttons?.join('|'), '确认|取消')
    main.dialogs[0]?.respond(0)
    assert.equal(await allowed, true)

    const denied = confirmation.confirm(request('deny-once'))
    await tick()
    assert.equal(main.dialogs.length, 2)
    main.dialogs[1]?.respond(1)
    assert.equal(await denied, false)

    fake.state.url = 'https://untrusted.invalid/'
    assert.equal(confirmation.available(), false)
    assert.equal(await confirmation.confirm(request('untrusted-document')), false)
    assert.equal(main.dialogs.length, 2)
    fake.state.url = 'file:///app/index.html'
    assert.equal(confirmation.available(), true)

    fake.state.contentsDestroyed = true
    assert.equal(confirmation.available(), false)
    assert.equal(await confirmation.confirm(request('destroyed-contents')), false)
    assert.equal(main.dialogs.length, 2)
  } finally {
    await dispose()
  }
  assert.equal(fake.windowListenerCount('closed'), 0)
  assert.equal(fake.contentsListenerCount('destroyed'), 0)
})

test('Profile confirmation serializes through the shared trusted queue and aborts queued or active requests', async (context: TestContext): Promise<void> => {
  const opened = await openTestProfile(context, 'serial')
  const confirmation = opened.resources.confirmation!
  const main = await createMainConfirmation()
  const fake = createTestWindow()
  const dispose = registerProfileConfirmation(controllerFor(opened.resources), fake.window as never, fake.state.url, main.trustedFor(fake.window))
  try {
    const first = confirmation.confirm(request('first'))
    await tick()
    const second = confirmation.confirm(request('second'))
    const queuedAbort = new AbortController()
    const queued = confirmation.confirm(request('queued-aborted'), { signal: queuedAbort.signal })
    await tick()
    assert.equal(main.dialogs.length, 1, 'only one native prompt may be active at a time')
    assert.equal(main.dialogs[0]?.box.message, 'first')
    queuedAbort.abort()
    assert.equal(await queued, false, 'queued cancellation resolves without opening a dialog')
    main.dialogs[0]?.respond(0)
    assert.equal(await first, true)
    await tick()
    assert.equal(main.dialogs.length, 2)
    assert.equal(main.dialogs[1]?.box.message, 'second')
    main.dialogs[1]?.respond(1)
    assert.equal(await second, false)

    const activeAbort = new AbortController()
    const active = confirmation.confirm(request('active-aborted'), { signal: activeAbort.signal })
    await tick()
    assert.equal(main.dialogs.length, 3)
    assert.equal(main.dialogs[2]?.box.message, 'active-aborted')
    activeAbort.abort()
    assert.equal(await active, false)
    assert.equal(main.dialogs[2]?.box.signal?.aborted, true)
    await tick()
    const afterAbort = confirmation.confirm(request('after-abort'))
    await tick()
    assert.equal(main.dialogs.length, 4)
    assert.equal(main.dialogs[3]?.box.message, 'after-abort')
    main.dialogs[3]?.respond(0)
    assert.equal(await afterAbort, true)
  } finally {
    await dispose()
  }
})

test('Profile confirmation rejects stale generation approvals and reattached-window replacement', async (context: TestContext): Promise<void> => {
  const opened = await openTestProfile(context, 'stale')
  const confirmation = opened.resources.confirmation!
  const main = await createMainConfirmation()
  const fake = createTestWindow()
  const dispose = registerProfileConfirmation(controllerFor(opened.resources), fake.window as never, fake.state.url, main.trustedFor(fake.window))
  try {
    const stale = confirmation.confirm(request('old-generation'))
    await tick()
    assert.equal(main.dialogs.length, 1)
    opened.resources.scope.generation = 'next-generation'
    main.dialogs[0]?.respond(0)
    assert.equal(await stale, false, 'a prompt started before a generation change must not approve')

    const fresh = confirmation.confirm(request('new-generation'))
    await tick()
    assert.equal(main.dialogs.length, 2)
    main.dialogs[1]?.respond(0)
    assert.equal(await fresh, true)

    const oldWindow = confirmation.confirm(request('old-window'))
    await tick()
    assert.equal(main.dialogs.length, 3)
    const nextWindow = createTestWindow()
    const nextMain = await createMainConfirmation()
    const disposeNext = registerProfileConfirmation(controllerFor(opened.resources), nextWindow.window as never, nextWindow.state.url, nextMain.trustedFor(nextWindow.window))
    try {
      assert.equal(await oldWindow, false, 'reattaching a new window invalidates the previous window binding')
      assert.equal(main.dialogs[2]?.box.signal?.aborted, true)
      const throughNext = confirmation.confirm(request('next-window'))
      await tick()
      assert.equal(nextMain.dialogs.length, 1)
      assert.equal(main.dialogs.length, 3, 'the previous window no longer receives prompts')
      assert.equal(nextMain.dialogs[0]?.box.message, 'next-window')
      nextMain.dialogs[0]?.respond(0)
      assert.equal(await throughNext, true)
    } finally {
      await disposeNext()
    }
    assert.equal(confirmation.available(), false)
    assert.equal(await confirmation.confirm(request('after-next-dispose')), false)
  } finally {
    await dispose()
  }
})

test('Profile confirmation aborts pending prompts when the window is destroyed or the Profile is released', async (context: TestContext): Promise<void> => {
  const opened = await openTestProfile(context, 'teardown')
  const confirmation = opened.resources.confirmation!
  const main = await createMainConfirmation()
  const fake = createTestWindow()
  const dispose = registerProfileConfirmation(controllerFor(opened.resources), fake.window as never, fake.state.url, main.trustedFor(fake.window))
  try {
    const windowClosed = confirmation.confirm(request('window-closed'))
    await tick()
    assert.equal(main.dialogs.length, 1)
    fake.emitWindow('closed')
    assert.equal(await windowClosed, false)
    await tick()
    assert.equal(confirmation.available(), false)
    assert.equal(await confirmation.confirm(request('after-close')), false)
    assert.equal(main.dialogs.length, 1)
  } finally {
    await dispose()
  }

  const secondWindow = createTestWindow()
  const secondMain = await createMainConfirmation()
  const disposeSecond = registerProfileConfirmation(controllerFor(opened.resources), secondWindow.window as never, secondWindow.state.url, secondMain.trustedFor(secondWindow.window))
  try {
    const releasing = confirmation.confirm(request('profile-release'))
    await tick()
    assert.equal(secondMain.dialogs.length, 1)
    await opened.storage.release()
    assert.equal(await releasing, false)
    assert.equal(confirmation.available(), false)
    assert.equal(await confirmation.confirm(request('after-release')), false)
    assert.equal(secondMain.dialogs.length, 1)
  } finally {
    await disposeSecond()
  }
})

test('real Profile close/reopen and maintenance keep the same window confirmation attached', async (context: TestContext): Promise<void> => {
  const controller = await openControllerProfile(context, 'reopen')
  let first: ProfileResources | undefined
  await controller.use((resources): void => {
    first = resources
  })
  const firstResources = first!
  const firstScope = { ...firstResources.scope }
  assert.equal(firstResources.confirmation?.available(), false)

  const main = await createMainConfirmation()
  const fake = createTestWindow()
  const dispose = registerProfileConfirmation(controller, fake.window as never, fake.state.url, main.trustedFor(fake.window))
  try {
    await tick()
    assert.equal(firstResources.confirmation?.available(), true)
    assert.equal(await ask(firstResources.confirmation!, main, 'before-maintenance', 0), true)

    const closing = firstResources.confirmation!.confirm(request('aborted-by-maintenance'))
    await tick()
    assert.equal(main.dialogs.at(-1)?.box.message, 'aborted-by-maintenance')
    await controller.maintain(async (): Promise<void> => {})
    assert.equal(await closing, false, 'detach must cancel prompts started against the closed scope')
    assert.equal(firstResources.confirmation?.available(), false)
    assert.equal(await firstResources.confirmation!.confirm(request('old-scope-after-close')), false)
    const dialogsBeforeReopen = main.dialogs.length

    let reopened: ProfileResources | undefined
    await controller.use((resources): void => {
      reopened = resources
    })
    const secondResources = reopened!
    assert.notEqual(secondResources, firstResources)
    assert.notEqual(secondResources.scope.scopeId, firstScope.scopeId)
    assert.notEqual(secondResources.scope.generation, firstScope.generation)
    assert.equal(secondResources.confirmation?.available(), true)
    assert.equal(await ask(secondResources.confirmation!, main, 'after-reopen', 0), true)
    assert.equal(main.dialogs.length, dialogsBeforeReopen + 1, 'reopened Profile must reach main confirmation through the retained window')
    assert.equal(await firstResources.confirmation!.confirm(request('stale-scope-after-reopen')), false)
    assert.equal(main.dialogs.length, dialogsBeforeReopen + 1, 'old resources cannot prompt after reopen')

    await controller.shutdown()
    assert.equal(secondResources.confirmation?.available(), false)
    assert.equal(await secondResources.confirmation!.confirm(request('after-shutdown')), false)
    assert.equal(main.dialogs.length, dialogsBeforeReopen + 1)
  } finally {
    await dispose()
  }
})

test('real Profile disconnect suspends confirmation, cancels pending prompts and resume restores it', async (context: TestContext): Promise<void> => {
  const controller = await openControllerProfile(context, 'suspend')
  let current: ProfileResources | undefined
  await controller.use((resources): void => {
    current = resources
  })
  const resources = current!
  const main = await createMainConfirmation()
  const fake = createTestWindow()
  const dispose = registerProfileConfirmation(controller, fake.window as never, fake.state.url, main.trustedFor(fake.window))
  try {
    await tick()
    assert.equal(resources.confirmation?.available(), true)
    assert.equal(await ask(resources.confirmation!, main, 'before-disconnect', 0), true)

    const pending = resources.confirmation!.confirm(request('aborted-by-disconnect'))
    await tick()
    assert.equal(main.dialogs.at(-1)?.box.message, 'aborted-by-disconnect')
    await controller.disconnect()
    assert.equal(await pending, false, 'suspend must cancel prompts started before disconnect')
    assert.equal(resources.confirmation?.available(), false)
    const dialogsWhileSuspended = main.dialogs.length
    assert.equal(await resources.confirmation!.confirm(request('while-suspended')), false)
    assert.equal(main.dialogs.length, dialogsWhileSuspended, 'suspended Profile must not display a prompt')

    await controller.resume()
    assert.equal(resources.confirmation?.available(), true, 'resume must rebind the retained window surface')
    assert.equal(await ask(resources.confirmation!, main, 'after-resume', 0), true)
    assert.equal(main.dialogs.length, dialogsWhileSuspended + 1)
  } finally {
    await dispose()
  }
})

test('runtime-lost disconnect fails closed and recover restores confirmation for the retained window', async (context: TestContext): Promise<void> => {
  const controller = await openControllerProfile(context, 'runtime-lost')
  let current: ProfileResources | undefined
  await controller.use((resources): void => {
    current = resources
  })
  const resources = current!
  const main = await createMainConfirmation()
  const fake = createTestWindow()
  const dispose = registerProfileConfirmation(controller, fake.window as never, fake.state.url, main.trustedFor(fake.window))
  try {
    await tick()
    assert.equal(resources.confirmation?.available(), true)
    const pending = resources.confirmation!.confirm(request('aborted-by-runtime-loss'))
    await tick()
    assert.equal(main.dialogs.at(-1)?.box.message, 'aborted-by-runtime-loss')
    await controller.disconnect(true)
    assert.equal(await pending, false, 'runtime-lost suspend must cancel prompts')
    assert.equal(resources.confirmation?.available(), false)
    const dialogsWhileLost = main.dialogs.length
    assert.equal(await resources.confirmation!.confirm(request('while-lost')), false)
    assert.equal(main.dialogs.length, dialogsWhileLost)
    await assert.rejects(controller.resume(), /recovery or shutdown retry/)

    await controller.recover({ ...resources.scope })
    assert.equal(resources.confirmation?.available(), true, 'recover must rebind the retained window surface after runtime loss')
    assert.equal(await ask(resources.confirmation!, main, 'after-runtime-recover', 0), true)
    assert.equal(main.dialogs.length, dialogsWhileLost + 1)
  } finally {
    await dispose()
  }
})

test('window registered before Profile open attaches when controller use opens the Profile', async (context: TestContext): Promise<void> => {
  const controller = await openControllerProfile(context, 'closed-before-register')
  const main = await createMainConfirmation()
  const fake = createTestWindow()
  const dispose = registerProfileConfirmation(controller, fake.window as never, fake.state.url, main.trustedFor(fake.window))
  try {
    let current: ProfileResources | undefined
    await controller.use((resources): void => {
      current = resources
    })
    assert.equal(current?.confirmation?.available(), true)
    assert.equal(await ask(current!.confirmation!, main, 'after-implicit-open', 0), true)
  } finally {
    await dispose()
  }
})

test('failed initial attach retries on resume and recover keeps the window surface usable', async (context: TestContext): Promise<void> => {
  const controller = await openControllerProfile(context, 'recover')
  let current: ProfileResources | undefined
  await controller.use((resources): void => {
    current = resources
  })
  const resources = current!
  const main = await createMainConfirmation()
  const fake = createTestWindow()
  await controller.disconnect()
  const dispose = registerProfileConfirmation(controller, fake.window as never, fake.state.url, main.trustedFor(fake.window))
  try {
    assert.equal(resources.confirmation?.available(), false, 'attach rejection during suspension must fail closed')
    await controller.resume()
    assert.equal(resources.confirmation?.available(), true, 'resume activation must retry the retained window surface')
    assert.equal(await ask(resources.confirmation!, main, 'after-resume', 0), true)

    const oldGeneration = resources.scope.generation
    const recovering = resources.confirmation!.confirm(request('aborted-by-recover'))
    await tick()
    assert.equal(main.dialogs.at(-1)?.box.message, 'aborted-by-recover')
    await controller.recover({ ...resources.scope })
    assert.equal(await recovering, false, 'recover must cancel prompts from the previous generation')
    assert.notEqual(resources.scope.generation, oldGeneration)
    assert.equal(resources.confirmation?.available(), true)
    const dialogsBeforeRecoverConfirm = main.dialogs.length
    assert.equal(await ask(resources.confirmation!, main, 'after-recover', 0), true)
    assert.equal(main.dialogs.length, dialogsBeforeRecoverConfirm + 1)
  } finally {
    await dispose()
  }
})
