import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { InboxSendSchema, TaskStateSchema, parseDto, teamMessageBytes, teamMessageContent, teamMessageLimit, type InboxSend, type InboxReceipt } from '@workspace/shared'
import { fixture } from './fixtures/pi.ts'
import type { ProfileResources } from '../src/app/profile-services.ts'
import { actorActivations } from '../src/execution/agent/actor-activations.ts'
import { teamCaller, teamHost } from '../src/sessions/agent-team.ts'
import { subagentHost, subagentParent } from '../src/execution/agent/subagent-host.ts'
import { appendInbox, inboxReceipt, inboxPiMessage, prepareInboxSend, prepareTeamInboxSend } from '../src/sessions/inbox-execution.ts'
import { openSessionJournal } from '../src/sessions/session-journal.ts'
import { openConversationStore } from '../src/sessions/conversation-store.ts'
import { openSessionTaskStore } from '../src/sessions/session-task-store.ts'
import { readBlob, writeBlob } from '../src/storage/local-files.ts'

const boundaryMessage = (sender: string): string => 'x'.repeat(teamMessageLimit - teamMessageBytes(teamMessageContent(sender, '')))

test('Team budget counts exact UTF-8 serialized blocks, escaping and authenticated sender', (): void => {
  for (const message of ['ascii', '中文😀', '\n\r\t"\\', '\ud800']) {
    const content = teamMessageContent('reviewer', message)
    assert.deepEqual(content, [
      { type: 'text', text: 'Team message from reviewer:' },
      { type: 'text', text: message },
    ])
    assert.equal(teamMessageBytes(content), Buffer.byteLength(JSON.stringify(content), 'utf8'))
  }
  assert.equal(teamMessageBytes(teamMessageContent('lead', boundaryMessage('lead'))), 65536)
  assert.equal(teamMessageBytes(teamMessageContent('lead', `${boundaryMessage('lead')}x`)), 65537)
  assert.ok(teamMessageBytes(teamMessageContent('reviewer', boundaryMessage('lead'))) > teamMessageLimit)
})

test('long Team messages reach Lead and peers intact, reject oversized sends and survive cold recovery', async (): Promise<void> => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'TwilightHarness-team-message-')))
  const f = await fixture()
  await f.run([{ calls: [{ name: 'submit_text_draft', args: { text: 'Ready' } }] }])
  const journal = openSessionJournal(directory)
  const conversations = await openConversationStore(journal, () => {})
  await conversations.ensure(f.current())
  f.resources.conversations = conversations
  // Only text is sent here, so the existing Pi fixture supplies every resource used by Inbox preparation.
  const resources = f.resources as ProfileResources
  const artifacts = join(directory, 'artifacts')
  resources.writeArtifact = (_input, bytes) => writeBlob(artifacts, bytes)
  resources.readArtifact = (_projectId, ref) => readBlob(artifacts, ref).toString('utf8')
  const current = f.current
  let wakes = 0
  const send = async (_sessionId: string, value: InboxSend, team: boolean): Promise<InboxReceipt> => {
    const input = (team ? prepareTeamInboxSend : prepareInboxSend)(resources, current(), value)
    let receipt: InboxReceipt | undefined
    await conversations.update(current().agent!.sessionId, (saved) => {
      const result = appendInbox(saved, current(), input, 1)
      receipt = inboxReceipt(result.message)
      if (result.inserted && input.wakeup) wakes++
      return saved
    })
    return receipt!
  }
  const unused = (): never => {
    throw new Error('Unexpected fixture operation')
  }
  resources.taskControl = {
    confirmed: () => true,
    wake: () => {
      wakes++
    },
    send: (id, input) => send(id, input, false),
    sendTeam: (id, input) => send(id, input, true),
    subagents: subagentHost(resources),
    maintain: unused,
    view: unused,
    create: unused,
    submit: unused,
    confirmSubmission: unused,
    reconnect: unused,
    disconnect: unused,
    close: unused,
  }
  const actors = actorActivations(resources.scope)
  actors.attach(current())
  try {
    const taskId = current().taskId
    const projectId = current().projectId
    const sessionId = current().agent!.sessionId
    const team = teamHost(resources)
    const first = await team.spawn(teamCaller(current()), { expectedRevision: team.list(teamCaller(current())).revision, name: 'reviewer', description: 'Review', prompt: 'Review' })
    const second = await team.spawn(teamCaller(current()), { expectedRevision: team.list(teamCaller(current())).revision, name: 'editor', description: 'Edit', prompt: 'Edit' })
    const long = `  ${'中文😀\n"\\'.repeat(1600)}  `
    assert.ok(long.length > 8000)
    assert.ok(teamMessageBytes(teamMessageContent('reviewer', long)) < teamMessageLimit)
    const peerRequest = randomUUID()
    await team.send(teamCaller(current()), first.name, boundaryMessage('lead'))
    const firstInput = current().children.find((child) => child.id === first.id)!.work!.inputs![0]!
    assert.equal(resources.readArtifact(projectId, firstInput.content), `Team message from lead:\n${boundaryMessage('lead')}`)
    const beforeWake = wakes
    await team.send(teamCaller(current(), first.id), second.name, long, undefined, peerRequest)
    await team.send(teamCaller(current(), first.id), second.name, long, undefined, peerRequest)
    assert.equal(wakes, beforeWake + 1)
    const peer = current().children.find((child) => child.id === second.id)!
    assert.equal(peer.work!.inputs!.length, 1, 'retry does not duplicate delivery')
    const peerRef = peer.work!.inputs![0]!.content
    const peerText = `Team message from reviewer:\n${long}`
    assert.equal(resources.readArtifact(projectId, peerRef), peerText)
    assert.deepEqual(peer.work!.agent.pendingInputs, [peerRef])
    const leadRequest = randomUUID()
    await team.send(teamCaller(current(), first.id), 'lead', long, undefined, leadRequest)
    await team.send(teamCaller(current(), first.id), 'lead', long, undefined, leadRequest)
    assert.equal(wakes, beforeWake + 2)
    const leadRows = conversations.find(taskId)!.turns.filter((row) => row.requestId === leadRequest)
    assert.equal(leadRows.length, 1)
    const leadInput = leadRows[0]!
    assert.deepEqual(
      leadInput.content,
      teamMessageContent('reviewer', long).map((part) => ({ kind: 'text', text: part.text })),
    )
    assert.deepEqual(inboxPiMessage(resources, current(), leadInput).content.slice(1), teamMessageContent('reviewer', long))
    const before = current().children.find((child) => child.id === second.id)!.work!.inputs!.length
    await assert.rejects(team.send(teamCaller(current()), second.name, `${boundaryMessage('lead')}x`), { code: 'TEAM_MESSAGE_TOO_LARGE' })
    await assert.rejects(team.send(teamCaller(current(), first.id), second.name, boundaryMessage('lead')), { code: 'TEAM_MESSAGE_TOO_LARGE' })
    await assert.rejects(team.send(teamCaller(current(), first.id), 'lead', '😀'.repeat(17000)), { code: 'TEAM_MESSAGE_TOO_LARGE' })
    assert.equal(current().children.find((child) => child.id === second.id)!.work!.inputs!.length, before)
    assert.throws(() => resources.taskControl!.subagents.send(subagentParent(current()), { childId: second.id, text: 'x'.repeat(2001) }))
    const ordinary: InboxSend = {
      id: randomUUID(),
      requestId: randomUUID(),
      source: { kind: 'team', id: first.id },
      content: [{ kind: 'text', text: 'x'.repeat(8001) }],
      target: 'next-step',
      wakeup: true,
    }
    assert.throws(() => parseDto(InboxSendSchema, ordinary))
    await assert.rejects(resources.taskControl.send(sessionId, ordinary))
    await assert.rejects(
      resources.taskControl.send(sessionId, {
        ...ordinary,
        content: [
          { kind: 'text', text: 'x'.repeat(4001) },
          { kind: 'text', text: 'y'.repeat(4001) },
        ],
      }),
      /exceeds limit/,
    )
    const validate = (value: unknown) => parseDto(TaskStateSchema, value)
    const store = openSessionTaskStore(journal, { session: sessionId, key: `task:${taskId}`, initial: current(), validate, metadata: () => ({}) })
    await store.commit(
      current().revision,
      () => {},
      (saved) => ({ ...saved, revision: saved.revision + 1 }),
    )
    await store.close()
    await conversations.close()
    const cold = openSessionJournal(directory)
    const restored = await openConversationStore(cold, () => {})
    const entry = cold.entry(`task:${taskId}`)!
    const restoredTask = openSessionTaskStore(cold, { session: entry.session, key: entry.key, entry, validate, metadata: () => ({}) })
    try {
      const saved = restoredTask.read()
      const savedPeer = saved.children.find((child) => child.id === second.id)!
      assert.equal(resources.readArtifact(projectId, savedPeer.work!.inputs![0]!.content), peerText)
      assert.deepEqual(savedPeer.work!.agent.pendingInputs, [peerRef])
      const savedLead = restored.find(taskId)!.turns.find((row) => row.requestId === leadRequest)!
      assert.deepEqual(savedLead.content, leadInput.content)
      assert.deepEqual(inboxPiMessage(resources, saved, savedLead).content.slice(1), teamMessageContent('reviewer', long))
    } finally {
      await restoredTask.close()
      await restored.close()
    }
  } finally {
    actors.detach()
    await conversations.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
