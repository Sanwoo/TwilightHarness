import type { WorkflowDirectory, WorkflowEvent, WorkflowRecord } from '@workspace/shared'
import { parseDto } from '@workspace/shared/common'
import { WorkflowRecordSchema } from '@workspace/shared/capabilities'
import type { SessionJournal } from '../../sessions/session-journal.ts'
import type { DurableStore } from '../../storage/durable-store.ts'

export interface WorkflowHistory {
  summary: (projectId: string, conversationId: string) => { count: number; active: number }
  record: (info: Omit<WorkflowRecord, 'revision' | 'event'>, event: WorkflowEvent) => Promise<void>
  list: (projectId: string, conversationId: string) => WorkflowDirectory
  close: () => Promise<void>
  drain: () => Promise<void>
  recover: () => Promise<void>
}

/** Ordinary Session journal facts only: opening history never recreates a process or a Promise. */
export const openWorkflowHistory = (journal: SessionJournal, guard: () => void, changed: (record: WorkflowRecord) => void = () => {}): WorkflowHistory => {
  const stores = new Map<string, DurableStore<WorkflowRecord>>()
  const live = new Set<string>()
  return {
    summary: (projectId, conversationId) => {
      guard()
      const records = journal
        .entries('workflow:')
        .map((entry) => parseDto(WorkflowRecordSchema, entry.metadata))
        .filter((row) => row.source.projectId === projectId && row.source.conversationId === conversationId)
      return { count: records.length, active: records.filter((row) => live.has(row.runId)).length }
    },
    record: async (info, event): Promise<void> => {
      let store = stores.get(info.runId)
      if (!store) {
        store = journal.open({
          session: info.owner,
          key: `workflow:${info.runId}`,
          projectId: info.source.projectId,
          ...(info.source.childId ? { parentSession: info.source.conversationId } : {}),
          initial: { revision: 0, ...info, event },
          validate: (value) => parseDto(WorkflowRecordSchema, value),
          metadata: (value) => value,
        })
        stores.set(info.runId, store)
      }
      const saved = await store.commit(store.revision(), guard, (saved) => ({ revision: saved.revision + 1, ...info, event }))
      if (event.type === 'workflow/end') live.delete(info.runId)
      else live.add(info.runId)
      changed(saved)
    },
    list: (projectId, conversationId) => {
      guard()
      const records = journal
        .entries('workflow:')
        .map((entry) => ({ entry, record: parseDto(WorkflowRecordSchema, entry.metadata) }))
        .filter(({ record }) => record.source.projectId === projectId && record.source.conversationId === conversationId)
        .slice(-100)
        .reverse()

      const events = new Map<string, Map<string, WorkflowEvent[]>>()
      for (const { entry } of records) {
        if (events.has(entry.session)) continue
        const grouped = new Map<string, WorkflowEvent[]>()
        for (const event of journal.events(entry.session)) {
          const values = event.operations.flatMap((operation) => (operation.type === 'domain/event' && operation.data.namespace === 'harness.workflow' ? [operation.data] : []))
          if (!values.length) continue
          const prior = grouped.get(event.key)
          if (prior) prior.push(...values)
          else grouped.set(event.key, values)
        }
        events.set(entry.session, grouped)
      }
      return records.map(({ entry, record }) => ({ record, events: events.get(entry.session)!.get(entry.key) ?? [] }))
    },
    close: async () => {
      live.clear()
      await Promise.all([...stores.values()].map((store) => store.close()))
    },
    drain: async () => {
      await Promise.all([...stores.values()].map((store) => store.drain()))
    },
    recover: async () => {
      live.clear()
      await Promise.all([...stores.values()].map((store) => store.recover()))
    },
  }
}
