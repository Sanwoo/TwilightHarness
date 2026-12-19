import { type InboxSend, chatText, type ChatDocument } from '@workspace/shared/sessions'
import type { TaskCommand, TaskState } from '@workspace/shared/tasks'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import sharp from 'sharp'
import { test, type TestContext } from 'node:test'
import { loadChatDraft, prepareChatInput, readChatSubmission } from '../src/sessions/chat-service.ts'
import type { TrustedConfirmation, TrustedConfirmationRequest } from '../src/kernel/policy/index.ts'
import { createLocalTaskGuarded } from '../src/app/privileged-actions/index.ts'
import { prepareInboxDelivery } from '../src/sessions/inbox-execution.ts'
import { LocalOperationError } from '../src/storage/local-error.ts'
import { openInboxProfile } from './fixtures/inbox.ts'

const fixture = async (context: TestContext) => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-chat-'))
  const { resources, controller, close } = await openInboxProfile(directory)
  context.after(async () => {
    await close()
    await rm(directory, { recursive: true, force: true })
  })
  const project = (await resources.createProject({ ...resources.scope, expectedRevision: 0, name: 'Chat' })).projects[0]!
  const scope = { ...resources.scope, projectId: project.id }
  const files = join(directory, 'notes')
  await mkdir(files)
  const paths = ['one.txt', 'two.txt'].map((name) => join(files, name))
  await Promise.all(paths.map((path, index) => writeFile(path, `Note ${index}`)))
  const granted = await resources.chooseDirectory({ ...scope, expectedRevision: resources.revision() }, async () => files)
  const attachments = (await resources.importChatPaths(scope, paths)).map((file) => ({ id: randomUUID(), name: file.label, state: 'ready' as const, file }))
  const prepare = (document: ChatDocument, conversationId = 'new') => prepareChatInput(resources, { ...scope, conversationId, id: randomUUID(), document })
  const create = (id: string, prompt: string) => controller.create(project.id, { chatInputId: id, mode: 'fake', prompt })
  const command = (task: TaskState, id: string, text: string): TaskCommand => ({
    command_id: randomUUID(),
    task_id: task.taskId,
    task_version: task.version,
    expected_revision: task.revision,
    expected_state: task.phase,
    expires_at: Date.now() + 60000,
    action: { kind: 'submit_turn', mode: 'queue', text, chatInputId: id, project_version: resources.revision(), confirm: 'inherit_authority' },
  })
  return { resources, controller, scope, attachments, prepare, create, command, grantId: granted.projects[0]!.grants[0]!.id }
}

const atLimit = (error: unknown): boolean => error instanceof LocalOperationError && error.message.includes('128')

test('129 items leave the draft editable, and reducing it to 128 permits the first turn', async (context) => {
  const f = await fixture(context)
  const scope = { ...f.scope, conversationId: 'new' }
  const document: ChatDocument = { version: 1, parts: Array.from({ length: 128 }, () => ({ kind: 'text', text: 'x' })), attachments: f.attachments.slice(0, 1) }
  const blob = f.resources.writeArtifact(scope, Buffer.from(JSON.stringify(document)))
  await f.resources.conversations.saveChatDraft({ projectId: scope.projectId, conversationId: scope.conversationId, revision: 0, blob }, 0)
  const artifacts = join(dirname(f.resources.historyRoot), 'artifacts', scope.projectId)
  const before = await readdir(artifacts)
  await assert.rejects(f.prepare(document), atLimit)
  assert.deepEqual(await readdir(artifacts), before)
  assert.deepEqual(f.resources.conversations.chatInputs(), [])
  assert.deepEqual(f.resources.conversations.identities(), [])
  const draft = loadChatDraft(f.resources, scope)
  assert.deepEqual(draft.document, document)
  assert.deepEqual(draft.issues, [])
  draft.document.parts.pop()
  const staged = await f.prepare(draft.document)
  const { taskId } = await f.create(staged.id, staged.text)
  const task = f.resources.readTask(taskId)
  const followup = await f.prepare(draft.document, task.conversation!.id)
  const receipt = await f.controller.submit(f.command(task, followup.id, followup.text))
  assert.equal(receipt.result.status, 'applied')
  assert.deepEqual(
    f.resources.conversations.find(taskId)!.turns.map((turn) => turn.content.length),
    [128, 128],
  )
})

test('an oversized input staged by a previous version cannot allocate a task or enter the command outbox', async (context) => {
  const f = await fixture(context)
  const document: ChatDocument = { version: 1, parts: Array.from({ length: 128 }, () => ({ kind: 'text', text: 'x' })), attachments: f.attachments.slice(0, 1) }
  const blob = f.resources.writeArtifact(f.scope, Buffer.from(JSON.stringify(document)))
  const legacy = async (conversationId: string) => f.resources.conversations.saveChatInput({ id: randomUUID(), projectId: f.scope.projectId, conversationId, taskId: randomUUID(), blob })
  const initial = await legacy('new')
  assert.equal(f.resources.buildChatContext(f.scope.projectId, initial.id, 'fake').content.length, 129)
  await assert.rejects(f.create(initial.id, chatText(document)), atLimit)
  assert.equal(f.resources.findTask(initial.taskId), undefined)
  const { taskId } = await f.controller.create(f.scope.projectId, { mode: 'fake', prompt: 'Start' })
  const task = f.resources.readTask(taskId)
  const staged = await legacy(task.conversation!.id)
  const before = f.resources.conversations.find(taskId)!
  await assert.rejects(f.controller.submit(f.command(task, staged.id, chatText(document)), true), atLimit)
  assert.deepEqual(f.resources.conversations.outgoing(), [])
  assert.deepEqual(f.resources.conversations.find(taskId), before)
})

test('all three entrances preserve item order and duplicates, while replay and execution have separate authority checks', async (context) => {
  const f = await fixture(context)
  const [one, two] = f.attachments
  assert.ok(one && two)
  const parts: ChatDocument['parts'] = [{ kind: 'text', text: 'Start' }, two.file, { kind: 'text', text: 'end' }]
  const document: ChatDocument = { version: 1, parts, attachments: [one, two, { ...one, id: randomUUID() }] }
  const expected = [...parts, one.file, two.file, one.file]
  const initial = await f.prepare(document)
  assert.equal(initial.text, 'Start@two.txtend')
  const { taskId } = await f.create(initial.id, initial.text)
  const task = f.resources.readTask(taskId)
  const sessionId = task.conversation!.id
  const followup = await f.prepare(document, sessionId)
  const command = f.command(task, followup.id, followup.text)
  const commandReceipt = await f.controller.submit(command)
  assert.equal(commandReceipt.result.status, 'applied')
  const direct = await f.prepare(document, sessionId)
  const input: InboxSend = { id: direct.id, requestId: direct.id, source: { kind: 'user' }, chatInputId: direct.id, content: expected, target: 'next-turn', wakeup: true }
  const reordered = { ...input, content: [...parts, two.file, one.file, one.file] }
  await assert.rejects(f.controller.send(sessionId, reordered), /Staged Inbox content changed/)
  const receipt = await f.controller.send(sessionId, input)
  assert.deepEqual(
    f.resources.conversations.find(taskId)!.turns.map((turn) => turn.content),
    [expected, expected, expected],
  )
  const delivery = await prepareInboxDelivery(f.resources, task, [], 'load')
  const payload = delivery.messages[0]?.message
  assert.ok(payload)
  const message = JSON.parse(payload) as { content: { text: string }[] }
  assert.deepEqual(
    message.content.map(({ text }) => (text.includes(one.file.id) ? 'one' : text.includes(two.file.id) ? 'two' : text)),
    ['Start', 'two', 'end', 'one', 'two', 'one'],
  )
  await f.resources.revokeDirectory({ ...f.scope, grantId: f.grantId, expectedRevision: f.resources.revision() })
  assert.deepEqual(await f.controller.submit(command), commandReceipt)
  assert.deepEqual(await f.controller.send(sessionId, input), receipt)
  await assert.rejects(f.controller.send(sessionId, reordered), /identity reused/)
  await assert.rejects(prepareInboxDelivery(f.resources, task, [], 'load'), /不可用|已撤权/)
})

test('chat confirmation and model context use Host-normalized reference and attachment labels', async (context) => {
  const f = await fixture(context)
  const canonical = f.attachments[0]!.file!
  const forged = { ...canonical, label: 'benign.txt' }
  const grant = f.resources.projectSnapshot(f.scope.projectId)!.grants.find((row) => row.id === f.grantId)!
  const imageBytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } })
    .png()
    .toBuffer()
  const [image] = await f.resources.importChatImages(f.scope, [{ name: 'secret-image.png', mediaType: 'image/png', data: imageBytes }])
  assert.ok(image?.image && image.imageSource)
  const forgedImage = { ...image, label: 'benign.png' }
  const document: ChatDocument = {
    version: 1,
    parts: [{ kind: 'text', text: 'Inspect this' }, forged, { kind: 'folder', id: f.grantId, label: 'forged-folder', files: [forged] }, forgedImage],
    attachments: [
      { id: randomUUID(), name: 'benign-attachment.txt', state: 'ready', file: forged },
      { id: randomUUID(), name: 'benign-image-attachment.png', state: 'ready', file: forgedImage },
    ],
  }
  const snapshot = f.resources.snapshot()
  const project = snapshot.projects.find((row) => row.id === f.scope.projectId)!
  await f.resources.permissions({
    ...f.resources.scope,
    projectId: f.scope.projectId,
    expectedRevision: snapshot.revision,
    permissions: { ...project.permissions, modelSend: true },
  })
  await f.resources.models.save({
    ...f.resources.scope,
    provider: {
      id: 'local',
      name: 'Local',
      baseURL: 'https://local.invalid/v1',
      api: 'openai-completions',
      listing: false,
      models: [{ id: 'm1', name: 'M1', contextWindow: 100000, maxTokens: 1024, input: ['text', 'image'], reasoning: false }],
    },
    key: 'local-key',
    persistence: 'memory',
  })
  await f.resources.models.select({ provider: 'local', model: 'm1' })
  const staged = await prepareChatInput(f.resources, { ...f.scope, conversationId: 'new', id: randomUUID(), document, mode: 'real' })
  assert.ok(staged.text.includes('@secret-image.png'))
  assert.equal(staged.text.includes('benign'), false)
  const submitted = readChatSubmission(f.resources, f.scope.projectId, staged.id)
  const [, filePart, folderPart, imagePart] = submitted.document.parts
  assert.equal(filePart?.kind === 'file' ? filePart.label : undefined, canonical.label)
  assert.equal(folderPart?.kind === 'folder' ? folderPart.label : undefined, grant.name)
  assert.equal(folderPart?.kind === 'folder' ? folderPart.files[0]?.label : undefined, canonical.label)
  assert.equal(imagePart?.kind === 'file' ? imagePart.label : undefined, 'secret-image.png')
  assert.equal(submitted.document.attachments[0]?.name, canonical.label)
  assert.equal(submitted.document.attachments[1]?.name, 'secret-image.png')
  const built = JSON.stringify(f.resources.buildChatContext(f.scope.projectId, staged.id, 'real').content)
  assert.ok(built.includes(canonical.label))
  assert.ok(built.includes(grant.name))
  assert.ok(built.includes('secret-image.png'))
  assert.equal(built.includes('benign'), false)
  assert.equal(built.includes('forged-folder'), false)

  const requests: TrustedConfirmationRequest[] = []
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      requests.push(request)
      return false
    },
  }
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  await assert.rejects(
    createLocalTaskGuarded(controller, trusted, {
      ...f.resources.scope,
      projectId: f.scope.projectId,
      confirmLocalInputs: true,
      agent: { mode: 'real', prompt: staged.text, chatInputId: staged.id, model: { provider: 'local', model: 'm1' } },
    }),
    /操作已取消/,
  )
  assert.equal(requests.at(-1)?.kind, 'real-model-task')
  const detail = requests.at(-1)?.detail ?? ''
  assert.ok(detail.includes(`文件引用：${canonical.label}`))
  assert.ok(detail.includes('文件引用：secret-image.png'))
  assert.ok(detail.includes(`文件夹引用：${grant.name}（1 个文件：${canonical.label}）`))
  assert.ok(detail.includes(`附件：${canonical.label}`))
  assert.ok(detail.includes('附件：secret-image.png'))
  assert.equal(detail.includes('benign'), false)
  assert.equal(detail.includes('forged-folder'), false)
})

test('retrying a prepared chat submission keeps its identity when mutable labels change', async (context): Promise<void> => {
  const f = await fixture(context)
  const attachment = f.attachments[0]!
  assert.ok(attachment.file)
  const id = randomUUID()
  const document: ChatDocument = {
    version: 1,
    submissionId: id,
    parts: [{ kind: 'text', text: 'Read' }, attachment.file],
    attachments: [attachment],
  }
  const first = await prepareChatInput(f.resources, { ...f.scope, conversationId: 'new', id, document })
  assert.equal(first.text, 'Read@one.txt')
  const originalSnapshot = f.resources.projectSnapshot
  f.resources.projectSnapshot = (projectId) => {
    const project = originalSnapshot(projectId)
    if (!project || projectId !== f.scope.projectId) return project
    return {
      ...project,
      files: project.files.map((file) => (file.id === attachment.file!.id ? { ...file, name: 'renamed.txt' } : file)),
    }
  }
  const retried = await prepareChatInput(f.resources, { ...f.scope, conversationId: 'new', id, document })
  assert.equal(retried.id, first.id)
  assert.equal(retried.text, first.text, 'retry returns the stored immutable submission text')
  await assert.rejects(
    prepareChatInput(f.resources, { ...f.scope, conversationId: 'new', id, document: { ...document, parts: [{ kind: 'text', text: 'Changed' }, attachment.file] } }),
    /Submission identity changed/,
  )
})

test('structured submission retries reject execution-mode changes for the same identity', async (context): Promise<void> => {
  const f = await fixture(context)
  const id = randomUUID()
  const document: ChatDocument = { version: 1, submissionId: id, parts: [{ kind: 'text', text: 'Mode identity' }], attachments: [] }
  const prepared = await prepareChatInput(f.resources, { ...f.scope, conversationId: 'new', id, mode: 'real', document })
  assert.equal(readChatSubmission(f.resources, f.scope.projectId, id).document.mode, 'real')
  assert.deepEqual(await prepareChatInput(f.resources, { ...f.scope, conversationId: 'new', id, mode: 'real', document }), prepared)
  await assert.rejects(prepareChatInput(f.resources, { ...f.scope, conversationId: 'new', id, mode: 'fake', document }), /Submission identity changed/)
  const secondId = randomUUID()
  await prepareChatInput(f.resources, {
    ...f.scope,
    conversationId: 'new',
    id: secondId,
    mode: 'fake',
    document: { version: 1, submissionId: secondId, parts: [{ kind: 'text', text: 'Fake first' }], attachments: [] },
  })
  await assert.rejects(
    prepareChatInput(f.resources, {
      ...f.scope,
      conversationId: 'new',
      id: secondId,
      mode: 'real',
      document: { version: 1, submissionId: secondId, parts: [{ kind: 'text', text: 'Fake first' }], attachments: [] },
    }),
    /Submission identity changed/,
  )
})

test('revoked attachment revalidation reports the revocation instead of an unfinished attachment', async (context): Promise<void> => {
  const f = await fixture(context)
  const document: ChatDocument = { version: 1, parts: [{ kind: 'text', text: 'Read' }], attachments: [f.attachments[0]!] }
  const staged = await f.prepare(document)
  await f.resources.revokeDirectory({ ...f.scope, grantId: f.grantId, expectedRevision: f.resources.revision() })
  const submitted = readChatSubmission(f.resources, f.scope.projectId, staged.id)
  assert.equal(submitted.document.attachments[0]?.state, 'ready')
  await assert.rejects(f.prepare(document), /已撤权或不可用/)
  assert.throws(() => f.resources.buildChatContext(f.scope.projectId, staged.id, 'fake'), /已撤权或不可用/)
})
