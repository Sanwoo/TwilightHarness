import { createBuiltinPlugins, type PluginRuntime } from '../../src/app/plugin-runtime.ts'
import { createImageAttachments } from '../../src/resources/attachments/image-attachments.ts'
import { after } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openSessionJournal } from '../../src/sessions/session-journal.ts'
import { openConversationStore } from '../../src/sessions/conversation-store.ts'
import { randomUUID, createHash } from 'node:crypto'
import { TaskStateSchema, type TaskState } from '@workspace/shared/tasks'
import { parseDto, type BlobRef } from '@workspace/shared/common'
import { type LocalSnapshot } from '@workspace/shared/shell'
import { createFakeModel, type FakeStep } from '../../src/execution/models/pi-model.ts'
import { createPiRuntimeHost } from '../../src/execution/runtime/pi-agent-runtime.ts'
import { createPiBroker } from '../../src/execution/agent/pi-broker.ts'
import type { PiResources } from '../../src/execution/agent/pi-resources.ts'

type FixtureResources = PiResources & PluginRuntime & { snapshot: () => LocalSnapshot }

/** Build a deterministic main capability createPiFixture; the Agent and its loop remain the installed real code. */
export const createPiFixture = async (): Promise<{
  resources: FixtureResources
  current: () => TaskState
  run: (steps: FakeStep[]) => Promise<void>
  abort: AbortController
  controls: { readCount: number }
}> => {
  const directory = mkdtempSync(join(tmpdir(), 'TwilightHarness-pi-createPiFixture-'))
  const images = createImageAttachments(join(directory, 'attachments'), join(directory, 'cache'))
  const conversations = await openConversationStore(openSessionJournal(directory), () => {})
  after(async () => {
    await conversations.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const blobs = new Map<string, string>()
  const controls = { readCount: 0 }
  /** Retain immutable bytes under a main-issued content reference. */
  const blob = (text: string): BlobRef => {
    const ref = { id: randomUUID(), hash: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text) }
    blobs.set(ref.id, text)
    return ref
  }
  let task: TaskState = {
    taskId: randomUUID(),
    projectId: randomUUID(),
    revision: 1,
    version: 1,
    attempt: 1,
    generation: 'generation',
    owner_device_id: 'device',
    phase: 'running',
    children: [],
    usage: { requests: 0, outputTokens: 0 },
    sequence: 0,
    tools: [],
    messages: [],
    control: { project_version: 1, question_id: null, in_flight: false, receipts: [] },
    agent: {
      mode: 'fake',
      status: 'idle',
      prompt: blob('Summarize project'),
      sessionId: randomUUID(),
      inputIds: ['file'],
      checkpointMessages: 0,
      context: [],
      contextVersion: 0,
      sources: [],
      pendingInputs: [],
      draft: null,
      corrections: 0,
      elapsedMs: 0,
      notice: '',
    },
  }
  const resources: FixtureResources = {
    ...createBuiltinPlugins(),
    conversations,
    readImageAttachment: (_projectId, ref) => images.read(ref),
    requestImageAttachment: (_projectId, ref, route, signal) => images.request(ref, route, signal),
    executionSettings: () => ({ revision: 0, settings: { maxActiveSubagents: 8, maxDepth: 1 } }),
    revision: () => resources.snapshot().revision,
    readTaskVersion: (id, version) => {
      if (id !== task.taskId || version !== task.version) throw new Error('Task version unavailable')
      return structuredClone(task)
    },
    findTask: (id) => (id === task.taskId ? structuredClone(task) : undefined),
    /** Keep createPiFixture permission overrides visible to the production narrow reader. */
    projectSnapshot: (id): ReturnType<PiResources['projectSnapshot']> => resources.snapshot().projects.find((row): boolean => row.id === id),
    scope: { scopeId: 'scope', generation: 'generation' },
    readTask: (): TaskState => structuredClone(task),
    updateTask: async (_id, update): Promise<TaskState> => {
      const candidate = update(structuredClone(task))
      task = parseDto(TaskStateSchema, { ...candidate, revision: task.revision + 1, sequence: task.sequence + 1 })
      return structuredClone(task)
    },
    writeArtifact: (_input, bytes): BlobRef => blob(bytes.toString()),
    readArtifact: (_project, ref): string => {
      const text = blobs.get(ref.id)
      if (text === undefined) throw new Error('Missing blob')
      return text
    },
    readText: (_project, id): string => {
      controls.readCount++
      if (id !== 'file') throw new Error('Unauthorized file')
      return '项目: authorized text'
    },
    snapshot: () => ({
      scopeId: 'scope',
      generation: 'generation',
      version: 1,
      revision: 1,
      sequence: 0,
      models: { providers: [], selection: null },
      protectedStorage: false,
      executionSettings: { revision: 0, settings: { maxActiveSubagents: 8, maxDepth: 1 } },
      projects: [
        {
          id: task.projectId,
          name: 'Project',
          folder: { grantId: 'grant', name: 'Project', path: '/workspace/Project' },
          draftId: null,
          permissions: { fileAccess: true, modelSend: false, browserAccess: false },
          grants: [{ id: 'grant', name: 'grant', active: true }],
          files: [{ id: 'file', name: 'text.txt', bytes: 10, hash: 'a'.repeat(64), grantId: 'grant', version: 1, source: 'directory-import', readable: true }],
        },
      ],
    }),
    runtimeKey: async (): Promise<string> => {
      throw new Error('Fake must never read a key')
    },
  }
  const conversation = await conversations.ensure(task)
  task = { ...task, conversation: { id: conversation.id, turnId: conversation.firstTurnId, history: [] }, agent: { ...task.agent!, sessionId: conversation.id } }
  const abort = new AbortController()
  return {
    resources,
    controls,
    abort,
    current: (): TaskState => structuredClone(task),
    /** Inject only provider responses at the model stream boundary. */
    run: async (steps): Promise<void> => {
      const broker = createPiBroker({
        resources,
        task,
        admit: async (): Promise<void> => {},
        signal: abort.signal,
      })
      await createPiRuntimeHost({
        mode: 'fake',
        signal: abort.signal,
        stream: createFakeModel(steps),
        partial: (): void => {},
        request: broker.handle,
      }).run()
    },
  }
}
