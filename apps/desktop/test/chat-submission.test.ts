import type { InboxSend, TaskCommand, TaskState } from '@workspace/shared'
import { chatText, type ChatDocument } from '@workspace/shared/sessions'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { loadChatDraft, prepareChatInput } from '../src/sessions/chat-service.ts'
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
  const create = (id: string, prompt: string) => controller.create(project.id, { chatInputId: id, mode: 'fake', prompt, confirmModelSend: false })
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
  const { taskId } = await f.controller.create(f.scope.projectId, { mode: 'fake', prompt: 'Start', confirmModelSend: false })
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
