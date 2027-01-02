import { type JobListRequest, type JobView, jobMethods, jobTerminal } from '@workspace/shared/capabilities'
import { ipcMain, type BrowserWindow } from 'electron'

import type { ProfileController } from '../../kernel/contracts/controller.ts'
import type { CapabilityResources, ConversationResources, ExecutionPolicyResources, PluginRuntime, ProfileScopeResources, TaskApi } from '../../kernel/contracts/profile.ts'
import { verifyPiInputs } from '../../execution/agent/pi-verifier.ts'
import { createIpcRegistration } from '../../platform/ipc/ipc-registration.ts'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'

/** Reauthorize the exact local conversation and current file permission on every output read and control. */
type JobIpcResources = Pick<ProfileScopeResources, 'assertScope' | 'projectSnapshot'> &
  Pick<ExecutionPolicyResources, 'executionPolicy'> &
  Pick<ConversationResources, 'conversations'> &
  Pick<CapabilityResources, 'jobs' | 'jobHistory' | 'workflowHistory'> &
  Pick<TaskApi, 'findTask' | 'readTaskVersion'> &
  Pick<PluginRuntime, 'registry'>

const authorize = (resources: JobIpcResources, input: JobListRequest): void => {
  resources.assertScope(input)
  if (!resources.conversations.identities().some((entry) => entry.id === input.conversationId && entry.projectId === input.projectId))
    throw new LocalOperationError('后台 Job 所属的会话不存在或不属于当前项目，请刷新后重试。')
}
const addressed = (resources: JobIpcResources, input: JobListRequest & { jobId: string }): JobView => {
  const job = resources.jobs?.list().find((entry) => entry.id === input.jobId && entry.source.projectId === input.projectId && entry.source.conversationId === input.conversationId)
  if (!job) throw new LocalOperationError('后台 Job 已结束、不可用或不属于当前会话，请刷新后重试。')
  return job
}

export const registerJobIpc = (controller: ProfileController, window: BrowserWindow, url: string): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  registration.method(jobMethods.getActivitySummary, (input) =>
    controller.use((resources) => {
      authorize(resources, input)
      const live = resources.jobs?.list().filter((job) => job.source.projectId === input.projectId && job.source.conversationId === input.conversationId) ?? []
      const ids = new Set([...live.map((job) => job.id), ...resources.jobHistory.list(input.projectId, input.conversationId).map((row) => row.job.id)])
      return {
        jobs: { count: ids.size, active: live.filter((job) => !jobTerminal(job.status)).length },
        workflows: resources.workflowHistory.summary(input.projectId, input.conversationId),
      }
    }),
  )
  registration.method(jobMethods.getJobs, (input) =>
    controller.use((resources) => {
      authorize(resources, input)
      const live = resources.jobs?.list().filter((job) => job.source.projectId === input.projectId && job.source.conversationId === input.conversationId) ?? []
      const ids = new Set(live.map((job) => job.id))
      return { live, history: resources.jobHistory.list(input.projectId, input.conversationId).filter((entry) => !ids.has(entry.job.id)) }
    }),
  )
  registration.method(jobMethods.getJobOutput, (input) =>
    controller.use((resources) => {
      authorize(resources, input)
      const job = addressed(resources, input)
      const task = resources.readTaskVersion(job.source.taskId, job.source.taskVersion)
      const child = job.source.childId ? task.children.find((entry) => entry.id === job.source.childId) : undefined
      const agent = child?.work?.agent ?? task.agent
      if (!resources.projectSnapshot(input.projectId)?.permissions.fileAccess || !agent || (child?.work?.subagent?.authorization ?? task.authorization)?.fileAccess === false)
        throw new LocalOperationError('Job 输出需要项目文件访问权限，请核验授权后重试。')
      verifyPiInputs(resources.registry, task, agent, resources.projectSnapshot(task.projectId))
      return resources.jobs!.readAt(job.id, job.owner, input.from, input.limit)
    }),
  )
  registration.method(jobMethods.cancelJob, (input) =>
    controller.use(async (resources) => {
      authorize(resources, input)
      const job = addressed(resources, input)
      const task = resources.findTask(job.source.taskId)
      const child = job.source.childId ? task?.children.find((entry) => entry.id === job.source.childId) : undefined
      if ((child?.work?.agent?.mode ?? task?.agent?.mode) === 'fake' && !resources.executionPolicy.allowFakeModel) throw new LocalOperationError('演示会话仅用于开发与测试，不能继续执行。')
      const outcome = await resources.jobs!.cancel(job.id, job.owner, '用户请求取消', 'user')
      return { outcome, job: resources.jobs!.get(job.id, job.owner) }
    }),
  )
  return registration.dispose
}
