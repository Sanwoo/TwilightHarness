import type { BlobRef } from '@workspace/shared/common'
import type { JobView } from '@workspace/shared/capabilities'
import { inboxDelivery } from '@workspace/shared/sessions'
import type { CapabilityResources, ConversationResources, ExecutionResources, ProfileScopeResources, TaskApi, WorkspaceResources } from '../../kernel/contracts/profile.ts'
import { actorActivations } from '../../execution/agent/actor-activations.ts'
import { continueSubagent } from '../../execution/agent/subagent-host.ts'
import { createJobRegistry, type JobRegistry } from './job-registry.ts'

type JobHostResources = Pick<CapabilityResources, 'jobHistory'> &
  Pick<ConversationResources, 'conversations'> &
  Pick<ProfileScopeResources, 'scope'> &
  Pick<TaskApi, 'readTask' | 'updateTask'> &
  Partial<Pick<ExecutionResources, 'taskControl'>> &
  Pick<WorkspaceResources, 'writeArtifact'>

const notifyChildJob = async (resources: JobHostResources, childNotices: Map<string, BlobRef>, job: JobView, text: string): Promise<void> => {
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
  if (job.delivery === 'wakeup') resources.taskControl?.wake()
}

const notifyOwnerJob = async (resources: JobHostResources, job: JobView, text: string): Promise<void> => {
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
}

const notifyJob = async (resources: JobHostResources, childNotices: Map<string, BlobRef>, job: JobView): Promise<void> => {
  // Keep output in the ring until job_output consumes it, avoiding a second output ledger in the Inbox.
  const text = `background job ${job.id} (${job.kind}: ${job.label.split('\n')[0]!.slice(0, 120)}) finished [status: ${job.status}${job.detail ? `; ${job.detail.slice(0, 250)}` : ''}]. Read output with job_output.`
  if (job.source.childId) {
    await notifyChildJob(resources, childNotices, job, text)
    return
  }
  await notifyOwnerJob(resources, job, text)
}

const withdrawChildJob = async (resources: JobHostResources, childNotices: Map<string, BlobRef>, job: JobView): Promise<void> => {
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
}

const withdrawOwnerJob = async (resources: JobHostResources, job: JobView): Promise<void> => {
  await resources.conversations.update(job.owner, (saved) => ({
    ...saved,
    turns: saved.turns.map((input) =>
      input.id === job.id && input.status === 'waiting' ? { ...input, status: 'withdrawn', revision: input.revision + 1, notice: '结果已由 job_output 收集。' } : input,
    ),
  }))
}

const withdrawJob = async (resources: JobHostResources, childNotices: Map<string, BlobRef>, job: JobView): Promise<void> => {
  if (job.source.childId) {
    await withdrawChildJob(resources, childNotices, job)
    return
  }
  await withdrawOwnerJob(resources, job)
}

/** Adapt completion delivery to the existing owner Inbox and actor lifecycle, never to the starting Turn. */
export const createJobs = (resources: JobHostResources): JobRegistry => {
  const childNotices = new Map<string, BlobRef>()
  return createJobRegistry({
    record: resources.jobHistory.record,
    notify: (job) => notifyJob(resources, childNotices, job),
    withdraw: (job) => withdrawJob(resources, childNotices, job),
  })
}
