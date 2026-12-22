import { type JobHistory, type JobView, JobHistorySchema, jobTerminal } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import type { SessionJournal } from '../../sessions/session-journal.ts'
import type { DurableStore } from '../../storage/durable-store.ts'

export interface JobHistoryStore {
  record: (job: JobView, cause: JobHistory['cause'], producerReported: boolean) => Promise<void>
  list: (projectId: string, conversationId: string) => JobHistory[]
  removeSessions: (conversationId: string, sessionIds: readonly string[]) => Promise<void>
  close: () => Promise<void>
  drain: () => Promise<void>
  recover: () => Promise<void>
}

/** Lifecycle metadata joins the existing Session journal. No process handles or executable recovery intents are stored. */
export const openJobHistory = (journal: SessionJournal, guard: () => void, changed: (job: JobView) => void = () => {}): JobHistoryStore => {
  const stores = new Map<string, DurableStore<JobHistory>>()
  const owners = new Map<string, { owner: string; conversationId: string }>()
  return {
    record: async (job, cause, producerReported): Promise<void> => {
      let store = stores.get(job.id)
      if (!store) {
        store = journal.open({
          session: job.owner,
          key: `job:${job.id}`,
          projectId: job.source.projectId,
          ...(job.source.childId ? { parentSession: job.source.conversationId } : {}),
          initial: { revision: 0, event: 'job/registered', job, cause, producerReported: false },
          validate: (value) => parseDto(JobHistorySchema, value),
          metadata: (value) => value,
        })
        stores.set(job.id, store)
        owners.set(job.id, { owner: job.owner, conversationId: job.source.conversationId })
      }
      await store.commit(store.revision(), guard, (saved) => ({
        revision: saved.revision + 1,
        event: jobTerminal(job.status) ? 'job/settled' : 'job/registered',
        job,
        cause,
        producerReported,
      }))
      changed(job)
    },
    list: (projectId, conversationId) => {
      guard()
      return journal
        .entries('job:')
        .map((entry) => parseDto(JobHistorySchema, entry.metadata))
        .filter((entry) => entry.job.source.projectId === projectId && entry.job.source.conversationId === conversationId)
        .sort((left, right) => right.job.startedAt - left.job.startedAt)
        .slice(0, 100)
    },
    removeSessions: async (conversationId, sessionIds) => {
      const deleted = new Set(sessionIds)
      for (const [id, meta] of owners) {
        if (meta.conversationId !== conversationId && !deleted.has(meta.owner)) continue
        const store = stores.get(id)
        if (store) await store.close()
        stores.delete(id)
        owners.delete(id)
      }
    },
    close: async (): Promise<void> => {
      await Promise.all([...stores.values()].map((store) => store.close()))
    },
    drain: async (): Promise<void> => {
      await Promise.all([...stores.values()].map((store) => store.drain()))
    },
    recover: async (): Promise<void> => {
      await Promise.all([...stores.values()].map((store) => store.recover()))
    },
  }
}
