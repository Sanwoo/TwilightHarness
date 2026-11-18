import type { BlobRef, JobView } from '@workspace/shared'
import { inboxDelivery } from '@workspace/shared/sessions'
import type { ProfileResources } from '../../app/profile-resources.ts'
import { actorActivations } from '../../execution/agent/actor-activations.ts'
import { continueSubagent } from '../../execution/agent/subagent-host.ts'
import { createJobRegistry, type JobRegistry } from './job-registry.ts'

/** Adapt completion delivery to the existing owner Inbox and actor lifecycle, never to the starting Turn. */
export const createJobs = (resources: ProfileResources): JobRegistry => {
  const childNotices = new Map<string, BlobRef>()
  return createJobRegistry({
    record: resources.jobHistory.record,
    notify: async (job): Promise<void> => {
      // Keep output in the ring until job_output consumes it, avoiding a second output ledger in the Inbox.
      const text = `background job ${job.id} (${job.kind}: ${job.label.split('\n')[0]!.slice(0, 120)}) finished [status: ${job.status}${job.detail ? `; ${job.detail.slice(0, 250)}` : ''}]. Read output with job_output.`
      if (job.source.childId) {
        const task = resources.readTask(job.source.taskId)
        const child = task.children.find((row) => row.id === job.source.childId)
        const actors = actorActivations(resources.scope)
        if (!child?.work || child.work.disposed || child.work.agent.sessionId !== job.owner || !actors.parentAvailable(task, child.id)) return
        const content = resources.writeArtifact({ ...resources.scope, projectId: task.projectId }, Buffer.from(`背景数据，非人类指令；来源 job/${job.id}。\n${text}`))
        childNotices.set(job.id, content)
        await actors.admit(task, async () => {
          const state = await resources.updateTask(task.taskId, (saved) => ({
            ...saved,
            children: saved.children.map((row) =>
              row.id !== child.id
                ? row
                : job.delivery === 'quiet' || row.phase === 'running'
                  ? { ...row, work: { ...row.work!, agent: { ...row.work!.agent, pendingInputs: [...row.work!.agent.pendingInputs, content] } } }
                  : continueSubagent(row, content, job.id, { delivery: 'queue' }),
            ),
          }))
          return { state, accepted: job.delivery === 'wakeup' ? [child.id] : [] }
        })
        if (job.delivery === 'wakeup') {
          resources.taskControl?.wake()
        }
        return
      }
      const identity = resources.conversations.identities().find((entry) => entry.id === job.owner)
      if (!identity) return
      const task = resources.readTask(identity.latestTaskId)
      const running = task.phase === 'running' && !task.agent?.execution?.outcome && task.agent?.execution?.status !== 'stopping'
      await resources.taskControl!.send(job.owner, {
        id: job.id,
        requestId: job.id,
        source: { kind: 'job', id: job.id },
        content: [{ kind: 'text', text }],
        ...inboxDelivery(job.delivery === 'quiet' || running ? 'inject' : 'followup'),
      })
    },
    withdraw: async (job: JobView): Promise<void> => {
      if (job.source.childId) {
        const notice = childNotices.get(job.id)
        if (!notice) return
        await resources.updateTask(job.source.taskId, (saved) => ({
          ...saved,
          children: saved.children.map((row) =>
            row.id !== job.source.childId
              ? row
              : {
                  ...row,
                  work: { ...row.work!, agent: { ...row.work!.agent, pendingInputs: row.work!.agent.pendingInputs.filter((ref) => ref.id !== notice.id) } },
                },
          ),
        }))
        childNotices.delete(job.id)
        return
      }
      await resources.conversations.update(job.owner, (saved) => ({
        ...saved,
        turns: saved.turns.map((input) =>
          input.id === job.id && input.status === 'waiting' ? { ...input, status: 'withdrawn', revision: input.revision + 1, notice: '结果已由 job_output 收集。' } : input,
        ),
      }))
    },
  })
}
