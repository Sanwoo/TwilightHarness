import {
  browserMethods,
  jobMethods,
  mcpMethods,
  processMethods,
  webMethods,
  workflowMethods,
  type BrowserBridge,
  type JobBridge,
  type McpBridge,
  type ProcessBridge,
  type WebBridge,
  type WorkflowBridge,
  pluginMethods,
  builtinMethods,
  type PluginBridge,
} from '@workspace/shared/capabilities'

import { profileMethods, type ProfileBridge } from '@workspace/shared/shell'
import { resourceMethods, workbenchMethods, type ResourceBridge, type WorkbenchBridge } from '@workspace/shared/resources'
import { scheduleMethods, type ScheduleBridge } from '@workspace/shared/schedules'
import { sessionMethods, worktreeMethods, type SessionBridge, type WorktreeBridge } from '@workspace/shared/sessions'
import { operationApprovalMethods, taskMethods, type OperationApprovalBridge, type TaskBridge } from '@workspace/shared/tasks'

import { validatedMethods } from '../../platform/ipc/preload-invoke.ts'

export const browserBridge: BrowserBridge = validatedMethods(browserMethods)
export const jobBridge: JobBridge = validatedMethods(jobMethods)
export const mcpBridge: McpBridge = validatedMethods(mcpMethods)
export const taskBridge: TaskBridge = validatedMethods(taskMethods)
export const webBridge: WebBridge = validatedMethods(webMethods)
export const scheduleBridge: ScheduleBridge = validatedMethods(scheduleMethods)
export const sessionBridge: SessionBridge = validatedMethods(sessionMethods)

export const resourceBridge: ResourceBridge = validatedMethods(resourceMethods)

export const workbenchBridge: Pick<WorkbenchBridge, keyof typeof workbenchMethods> = validatedMethods(workbenchMethods)

export const pluginBridge: Omit<PluginBridge, 'onBuiltinChanged' | 'onPluginManagerChanged'> = validatedMethods({ ...builtinMethods, ...pluginMethods })

export const operationApprovalBridge: OperationApprovalBridge = validatedMethods(operationApprovalMethods)

export const processBridge: ProcessBridge = validatedMethods(processMethods)

export const worktreeBridge: WorktreeBridge = validatedMethods(worktreeMethods)

export const workflowBridge: WorkflowBridge = validatedMethods(workflowMethods)

export const profileBridge: ProfileBridge = validatedMethods(profileMethods)
