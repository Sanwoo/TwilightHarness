import { createBuiltinPlugins } from '../../src/app/plugin-runtime.ts'
import { writeBackup, restoreBackup, verifyBackup, clearRebuildableCache } from '../../src/storage/local-backup.ts'
import { createImageAttachments } from '../../src/resources/attachments/image-attachments.ts'
import { openSessionJournal } from '../../src/sessions/session-journal.ts'
import { openConversationStore } from '../../src/sessions/conversation-store.ts'
import { readBlob } from '../../src/storage/local-files.ts'
import { smokeSessionPath } from './storage-smoke-journal.ts'
import type { PiOperation, PiReply } from '../../src/execution/runtime/runtime-protocol.ts'
import assert from 'node:assert/strict'
import { StorageRecoveryError } from '../../src/storage/local-error.ts'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { safeStorage } from 'electron'
import { openProfileResources, localDirectory, type ProfileResources } from '../../src/app/profile-services.ts'
import { createPiBroker } from '../../src/execution/agent/pi-broker.ts'
import { userQuestions } from '../../src/execution/control/user-questions.ts'
import { createTaskController } from '../../src/execution/control/task-controller.ts'
import { startRuntime } from '../../src/execution/runtime/runtime-process-host.ts'
import { createShellStorage } from '../../src/storage/shell-checkpoints.ts'
import { parseChatDocument, type TaskState, type ModelRoute } from '@workspace/shared'
import { openPluginManager } from '../../src/plugins/plugin-manager.ts'
import { createPluginHost } from '../../src/plugins/plugin-host.ts'
import { createToolRegistry } from '../../src/tools/tool-registry.ts'
import { createProcessHost } from '../../src/process/process-host.ts'
import { createRuntimeResolver } from '../../src/primary-runtime/runtime-resolver.ts'

/** Exercise real utilityProcess, real Pi and real immutable files/persist across two Electron processes. */
export const piStorageSmoke = async (profile: string, restart: boolean, stage: (phase: string) => void): Promise<void> => {
  // A no-op startup must still restore withdrawal authority from the real persisted ledger.
  const pluginDirectory = join(profile, 'plugin-withdrawal')
  const managerPath = join(pluginDirectory, 'plugins/manager.json')
  const withdrawn = { name: 'retired_tool', version: '1', hash: 'a'.repeat(64) }
  if (!restart) {
    mkdirSync(join(pluginDirectory, 'plugins'), { recursive: true })
    writeFileSync(
      managerPath,
      JSON.stringify({ snapshot: { version: 1, state: { revision: 1, plugins: [], operations: [], withdrawnCapabilities: [{ pluginId: 'retired', tools: [withdrawn], skills: [] }] } } }),
    )
  }
  const originalManager = readFileSync(managerPath)
  const registry = createToolRegistry()
  const pluginRuntime = createRuntimeResolver({
    source: join(pluginDirectory, 'unused-source'),
    manifestPin: join(pluginDirectory, 'unused-pin'),
    directory: join(pluginDirectory, 'runtime'),
    publish: () => {},
  })
  const pluginProcesses = createProcessHost(pluginRuntime)
  const manager = await openPluginManager({ directory: pluginDirectory, host: createPluginHost(registry), processes: pluginProcesses, runtime: pluginRuntime })
  try {
    assert.equal(registry.isWithdrawn(withdrawn), true)
    assert.equal(manager.view().revision, 1)
    assert.deepEqual(readFileSync(managerPath), originalManager)
  } finally {
    await manager.close()
    await pluginProcesses.close()
    await pluginRuntime.close()
  }
  const identity = { profileId: 'pi-profile', deviceId: 'pi-installation' }
  if (!restart) {
    mkdirSync(join(profile, 'batch-import'))
    const imports = await openProfileResources(createBuiltinPlugins(), join(profile, 'batch-import'), identity, safeStorage, process.platform, (): void => {})
    try {
      const project = (await imports.createProject({ ...imports.scope, expectedRevision: 0, name: 'Batch import' })).projects[0]!
      const directory = join(profile, 'batch-inputs')
      mkdirSync(directory)
      const first = join(directory, 'first.txt')
      const second = join(directory, 'second.txt')
      const image = join(directory, 'image.png')
      const { default: sharp } = await import('sharp')
      writeFileSync(
        image,
        await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } })
          .png()
          .toBuffer(),
      )
      writeFileSync(first, 'first')
      writeFileSync(second, Buffer.from([0xff]))
      await imports.chooseDirectory({ ...imports.scope, projectId: project.id, expectedRevision: imports.revision() }, async () => directory)
      const before = imports.snapshot()
      const scope = { ...imports.scope, projectId: project.id }
      await assert.rejects(imports.importChatPaths(scope, [first, image, second]))
      assert.deepEqual(imports.snapshot(), before, 'a failed batch must publish no files or revision')
      writeFileSync(second, 'second')
      const files = await imports.importChatPaths(scope, [first, image, second, first])
      assert.deepEqual(
        files.map((file) => file.label),
        ['first.txt', 'image.png', 'second.txt', 'first.txt'],
      )
      assert.equal(files[0]!.id, files[3]!.id)
      assert.equal(imports.revision(), before.revision + 1)
      assert.equal(imports.snapshot().projects[0]!.files.length, 2)
      await imports.importChatPaths(scope, [first, second])
      assert.equal(imports.revision(), before.revision + 1, 'duplicate imports need no publication')
    } finally {
      await imports.close()
    }
  }
  stage('resources-opening')
  const resources = await openProfileResources(createBuiltinPlugins(), profile, identity, safeStorage, process.platform, (): void => {})
  stage('resources-ready')
  /** Build a local-only fixture with an explicitly fixed original owner. */
  const create = async (store: ProfileResources): Promise<TaskState> => {
    const project = (await store.createProject({ ...store.scope, expectedRevision: store.snapshot().revision, name: 'Pi files' })).projects[0]!
    const directory = join(profile, `pi-input-${randomUUID()}`)
    mkdirSync(directory)
    writeFileSync(join(directory, 'input.txt'), '项目 Pi 本机授权文本。\n')
    const granted = await store.chooseDirectory({ ...store.scope, expectedRevision: store.snapshot().revision, projectId: project.id }, async (): Promise<string> => directory)
    await store.importDirectory({ ...store.scope, expectedRevision: store.snapshot().revision, projectId: project.id, grantId: granted.projects[0]!.grants[0]!.id })
    const task = await store.createTask({
      ...store.scope,
      expectedRevision: store.snapshot().revision,
      projectId: project.id,
      control: { project_version: store.revision(), question_id: null, in_flight: false, receipts: [] },
    })
    const prompt = store.writeArtifact({ ...store.scope, projectId: project.id }, Buffer.from('读取项目文本并提交草稿'))
    return store.updateTask(task.taskId, (state): TaskState => ({
      ...state,
      phase: 'running',
      usage: { requests: 0, outputTokens: 0 },
      agent: {
        sessionId: randomUUID(),
        inputIds: store
          .projectSnapshot(project.id)!
          .files.filter((file) => file.readable)
          .map((file) => file.id),
        checkpointMessages: 0,
        mode: 'fake',
        status: 'idle',
        prompt,
        context: [],
        contextVersion: 0,
        sources: [],
        pendingInputs: [],
        draft: null,
        corrections: 0,
        elapsedMs: 0,
        notice: '',
      },
    }))
  }
  const runtime = startRuntime(fileURLToPath(new URL('../../dist/runtime.js', import.meta.url)), await createShellStorage({ read: (): undefined => undefined, write: (): void => {} }), (): void => {})
  stage('runtime-started')
  const abort = new AbortController()
  const run = async (task: TaskState, signal: AbortSignal): Promise<TaskState> => {
    stage('execution-started')
    const broker = createPiBroker({
      resources,
      task,
      admit: async (): Promise<void> => {
        assert.equal(resources.readTask(task.taskId).owner_device_id, identity.deviceId)
      },
      signal,
    })
    await runtime.runPi({ runId: randomUUID(), taskId: task.taskId, version: task.version, attempt: task.attempt, mode: 'fake' }, broker.handle, signal)
    await broker.close()
    stage('execution-completed')
    return resources.readTask(task.taskId)
  }
  let task: TaskState
  if (restart) {
    const saved = resources.listTasks()[0]!
    assert.equal(saved.phase, 'requires_review')
    assert.equal(saved.agent!.execution!.outcome, 'interrupted')
    assert.equal(resources.conversations.find(saved.taskId)!.questions!.at(-1)!.status, 'unavailable')
    assert.ok(saved.tools.every((tool) => !!tool.result && !tool.recovery))
    stage('recovery-verified')
    let finish: (task: TaskState) => void = (): void => {}
    let fail: (error: unknown) => void = (): void => {}
    const resumed = new Promise<TaskState>((resolve, reject) => {
      finish = resolve
      fail = reject
    })
    const controller = createTaskController({
      resources,
      deviceId: identity.deviceId,
      verify: async (): Promise<void> => {},
      agentExecutor: async (next, signal): Promise<void> => {
        try {
          finish(await run(next, signal))
        } catch (error) {
          fail(error)
          throw error
        }
      },
    })
    const conversation = resources.conversations.find(saved.taskId)!
    assert.equal(conversation.held, true)
    stage('wake-sending')
    await controller.send(conversation.id, { id: randomUUID(), requestId: randomUUID(), source: { kind: 'user' }, content: [{ kind: 'text', text: '简洁风格' }], target: 'next-turn', wakeup: true })
    stage('wake-accepted')
    task = await resumed
    stage('controller-closing')
    await controller.close()
    assert.notEqual(task.taskId, saved.taskId)
    assert.notEqual(task.agent!.execution!.turnId, saved.agent!.execution!.turnId)
    assert.equal(resources.readTask(saved.taskId).agent!.execution!.outcome, 'interrupted')
  } else {
    const initial = await create(resources)
    const running = run(initial, abort.signal)
    const deadline = Date.now() + 30000
    while (resources.readTask(initial.taskId).phase !== 'waiting' || !resources.conversations.find(initial.taskId)?.questions?.some((row) => row.status === 'open')) {
      if (Date.now() >= deadline) throw new Error('Pi did not open its question')
      await new Promise<void>((resolve): void => {
        setTimeout(resolve, 20)
      })
    }
    const waiting = resources.readTask(initial.taskId)
    stage('question-open')
    assert.equal(waiting.phase, 'waiting')
    assert.equal(waiting.tools.at(-1)!.result, null)
    // Drain the live wait while retaining an unfinished Turn for the second process's real recovery.
    await resources.updateTask(initial.taskId, (state) => ({ ...state, phase: 'paused' }))
    await userQuestions(resources).cancel(resources.conversations.find(initial.taskId)!.id, 'unavailable')
    task = await running
  }
  const saved = resources.readTask(task.taskId)
  assert.equal(saved.phase, restart ? 'completed' : 'paused')
  assert.ok(saved.tools.every((tool): boolean => !!tool.result))
  for (const ref of [...saved.messages, ...saved.agent!.context]) assert.ok(resources.readArtifact(task.projectId, ref))
  if (restart) assert.match(resources.readArtifact(task.projectId, saved.agent!.draft!), /FakeModel/)
  stage('resources-closing')
  await resources.close()
  if (!restart) {
    const failureIdentity = { ...identity, profileId: 'pi-failure' }
    const failing = await openProfileResources(createBuiltinPlugins(), profile, failureIdentity, safeStorage, process.platform, (): void => {})
    const failedTask = await create(failing)
    const path = smokeSessionPath(localDirectory(profile, failureIdentity), failedTask)
    const original = readFileSync(path)
    const failingBroker = createPiBroker({ resources: failing, task: failedTask, admit: async (): Promise<void> => {}, signal: abort.signal })
    let injected = false
    await assert.rejects(
      runtime.runPi(
        { runId: randomUUID(), taskId: failedTask.taskId, version: 1, attempt: 1, mode: 'fake' },
        async (operation: PiOperation): Promise<PiReply> => {
          if (!injected && operation.kind === 'intent') {
            injected = true
            renameSync(path, `${path}.saved`)
            mkdirSync(path)
          }
          return failingBroker.handle(operation)
        },
        abort.signal,
      ),
      /Pi run failed/,
    )
    assert.equal(injected, true)
    assert.throws((): TaskState => failing.readTask(failedTask.taskId), StorageRecoveryError)
    rmSync(path, { recursive: true })
    renameSync(`${path}.saved`, path)
    assert.notDeepEqual(readFileSync(path), original)
    stage('failure-recovering')
    await failing.recover(failing.scope)
    const repaired = failing.readTask(failedTask.taskId)
    assert.equal(repaired.tools.length, 1)
    assert.equal(repaired.tools[0]!.recovery!.code, 'TOOL_NOT_STARTED')
    assert.equal(repaired.tools[0]!.executionStartedAt, undefined)
    assert.equal(failing.conversations.find(repaired.taskId)?.questions?.some((row) => row.status === 'open') ?? false, false)
    assert.equal(repaired.agent!.execution!.outcome, 'interrupted')
    await failing.close()
    stage('failure-recovered')
  }
  if (!restart) {
    stage('image-backup')
    const imageIdentity = { ...identity, profileId: 'image-backup' }
    const imageResources = await openProfileResources(createBuiltinPlugins(), profile, imageIdentity, safeStorage, process.platform, (): void => {})
    const imageTask = await create(imageResources)
    const conversation = await imageResources.conversations.ensure(imageTask)
    const sharp = (await import('sharp')).default
    const pixels = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#123456' } })
      .png()
      .toBuffer()
    const [file] = await imageResources.importChatImages({ ...imageResources.scope, projectId: imageTask.projectId }, [{ name: 'backup.png', mediaType: 'image/png', data: pixels }])
    const normalized = imageResources.readImageAttachment(imageTask.projectId, file!.image!).data
    const document = parseChatDocument({ version: 1, parts: [{ kind: 'text', text: '图片备份' }, file], attachments: [] })
    const blob = imageResources.writeArtifact({ ...imageResources.scope, projectId: imageTask.projectId }, Buffer.from(JSON.stringify(document)))
    await imageResources.conversations.saveChatDraft({ projectId: imageTask.projectId, conversationId: conversation.id, revision: 1, blob }, 0)
    await imageResources.conversations.saveChatInput({ id: randomUUID(), projectId: imageTask.projectId, conversationId: conversation.id, taskId: imageTask.taskId, blob })
    await imageResources.close()
    const backup = writeBackup(localDirectory(profile, imageIdentity), profile, imageIdentity, 'storage-smoke')
    const restored = restoreBackup(backup, profile, imageIdentity, 'storage-smoke')
    const history = await openConversationStore(openSessionJournal(restored), (): void => {})
    const images = createImageAttachments(join(restored, 'attachments/v1'), join(restored, 'cache/attachments'))
    try {
      for (const saved of [...history.chatDrafts(), ...history.chatInputs()]) {
        const document = parseChatDocument(JSON.parse(readBlob(join(restored, 'artifacts', saved.projectId), saved.blob).toString('utf8')) as unknown)
        const image = document.parts.find((part) => part.kind === 'file')!
        assert.equal(image.kind, 'file')
        if (image.kind !== 'file') throw new Error('Image reference missing')
        assert.deepEqual(images.read(image.image!).data, normalized)
        assert.equal(images.sourceBytes(image.image!, image.imageSource!), pixels.length)
      }
      assert.equal(history.chatDrafts().length, 1)
      assert.equal(history.chatInputs().length, 1)
    } finally {
      await history.close()
    }
    const route: ModelRoute = {
      api: 'openai-completions',
      provider: 'test',
      id: 'test',
      name: 'Test',
      baseURL: 'https://example.invalid',
      input: ['image'],
      contextWindow: 1000,
      maxTokens: 100,
      reasoning: false,
      imagePolicy: { maxPixels: 1, maxDimension: 1, maxBytes: 1024 },
    }
    const derived = await images.request(file!.image!, route)
    const cache = join(restored, 'cache/attachments/request-images')
    assert.ok(existsSync(cache))
    writeFileSync(join(cache, 'leftover.partial'), 'temporary')
    clearRebuildableCache(restored)
    assert.equal(existsSync(cache), false)
    assert.deepEqual(await images.request(file!.image!, route), derived)
    assert.equal(images.sourceBytes(file!.image!, file!.imageSource!), pixels.length)
    const object = images.resolve(file!.image!)
    rmSync(object.path)
    assert.throws(() => verifyBackup(restored, 'storage-smoke'), /持久图片缺失/)
    verifyBackup(backup, 'storage-smoke')
  }
  stage('runtime-stopping')
  await runtime.stop()
  stage('completed')
  console.log(`TWILIGHT_PI_STORAGE_OK restart=${restart}`)
}
