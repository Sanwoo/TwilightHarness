import { parseChatDocument } from '@workspace/shared/sessions'
import { type TaskState } from '@workspace/shared/tasks'
import { safeStorage } from 'electron'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBuiltinPlugins } from '../../src/app/plugin-runtime.ts'
import { openProfileResources, type ProfileResources } from '../../src/app/profile-resources.ts'
import { localDirectory } from '../../src/profile/directory.ts'
import { createPiBroker } from '../../src/execution/agent/pi-broker.ts'
import { createTaskController } from '../../src/execution/control/task-controller.ts'
import { userQuestions } from '../../src/execution/control/user-questions.ts'
import { startRuntime } from '../../src/execution/runtime/runtime-process-host.ts'
import { createImageAttachments } from '../../src/resources/attachments/image-attachments.ts'
import { openConversationStore } from '../../src/sessions/conversation-store.ts'
import { openSessionJournal } from '../../src/sessions/session-journal.ts'
import { restoreBackup, verifyBackup, writeBackup } from '../../src/storage/local-backup.ts'
import { readBlob } from '../../src/storage/local-files.ts'
import { createRuntimeProbeStorage } from '../../src/storage/runtime-probe-checkpoints.ts'

/** Exercise real utilityProcess, real Pi and real immutable files/persist across two Electron processes. */
export const piStorageSmoke = async (profile: string, restart: boolean, stage: (phase: string) => void): Promise<void> => {
  const identity = { profileId: 'pi-profile', deviceId: 'pi-installation' }
  stage('resources-opening')
  const { resources, storage: profileStorage } = await openProfileResources(createBuiltinPlugins(), profile, identity, safeStorage, process.platform, (): void => {}, { allowFakeModel: true })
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
  const runtime = startRuntime(
    fileURLToPath(new URL('../../dist/runtime.js', import.meta.url)),
    await createRuntimeProbeStorage({ read: (): undefined => undefined, write: (): void => {} }),
    (): void => {},
  )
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
      allowFakeModel: true,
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
  await profileStorage.seal()
  await profileStorage.release()
  if (!restart) {
    stage('image-backup')
    const imageIdentity = { ...identity, profileId: 'image-backup' }
    const { resources: imageResources, storage: imageStorage } = await openProfileResources(createBuiltinPlugins(), profile, imageIdentity, safeStorage, process.platform, (): void => {}, {
      allowFakeModel: true,
    })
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
    await imageStorage.seal()
    await imageStorage.release()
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
