import { jobMethodChannels, jobInputs, jobOutputs, jobTerminal, parseDto, type JobListRequest, type JobView } from '@workspace/shared'
import { ipcMain, type BrowserWindow } from 'electron'

import { createIpcRegistration } from '../ipc/ipc-registration.ts'
import type { ProfileController } from '../app/profile-controller.ts'
import type { ProfileResources } from '../app/profile-services.ts'
import { verifyPiInputs } from '../execution/agent/pi-verifier.ts'

/** Reauthorize the exact local conversation and current file permission on every output read and control. */
const authorize = (resources: ProfileResources, input: JobListRequest): void => {
  resources.loadPreferences(input)
  if (!resources.conversations.identities().some((entry) => entry.id === input.conversationId && entry.projectId === input.projectId)) throw new Error('Job Session unavailable')
}
const addressed = (resources: ProfileResources, input: JobListRequest & { jobId: string }): JobView => {
  const job = resources.jobs?.list().find((entry) => entry.id === input.jobId && entry.source.projectId === input.projectId && entry.source.conversationId === input.conversationId)
  if (!job) throw new Error('Job is historical or unavailable')
  return job
}

export const registerJobIpc = (controller: ProfileController, window: BrowserWindow, url: string): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  registration.input(jobMethodChannels.getActivitySummary, jobInputs.getActivitySummary, (input) =>
    controller.use((resources) => {
      authorize(resources, input)
      const live = resources.jobs?.list().filter((job) => job.source.projectId === input.projectId && job.source.conversationId === input.conversationId) ?? []
      const ids = new Set([...live.map((job) => job.id), ...resources.jobHistory.list(input.projectId, input.conversationId).map((row) => row.job.id)])
      return parseDto(jobOutputs.getActivitySummary, {
        jobs: { count: ids.size, active: live.filter((job) => !jobTerminal(job.status)).length },
        workflows: resources.workflowHistory.summary(input.projectId, input.conversationId),
      })
    }),
  )
  registration.input(jobMethodChannels.getJobs, jobInputs.getJobs, (input) =>
    controller.use((resources) => {
      authorize(resources, input)
      const live = resources.jobs?.list().filter((job) => job.source.projectId === input.projectId && job.source.conversationId === input.conversationId) ?? []
      const ids = new Set(live.map((job) => job.id))
      return parseDto(jobOutputs.getJobs, { live, history: resources.jobHistory.list(input.projectId, input.conversationId).filter((entry) => !ids.has(entry.job.id)) })
    }),
  )
  registration.input(jobMethodChannels.getJobOutput, jobInputs.getJobOutput, (input) =>
    controller.use((resources) => {
      authorize(resources, input)
      const job = addressed(resources, input)
      const task = resources.readTaskVersion(job.source.taskId, job.source.taskVersion)
      const child = job.source.childId ? task.children.find((entry) => entry.id === job.source.childId) : undefined
      const agent = child?.work?.agent ?? task.agent
      if (!resources.projectSnapshot(input.projectId)?.permissions.fileAccess || !agent || (child?.work?.subagent?.authorization ?? task.authorization)?.fileAccess === false)
        throw new Error('Job output authorization unavailable')
      verifyPiInputs(resources.registry, task, agent, resources.projectSnapshot(task.projectId))
      return parseDto(jobOutputs.getJobOutput, resources.jobs!.readAt(job.id, job.owner, input.from, input.limit))
    }),
  )
  registration.input(jobMethodChannels.cancelJob, jobInputs.cancelJob, (input) =>
    controller.use(async (resources) => {
      authorize(resources, input)
      const job = addressed(resources, input)
      const outcome = await resources.jobs!.cancel(job.id, job.owner, 'cancelled by the user', 'user')
      return parseDto(jobOutputs.cancelJob, { outcome, job: resources.jobs!.get(job.id, job.owner) })
    }),
  )
  return registration.dispose
}
