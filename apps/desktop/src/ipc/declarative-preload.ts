import { browserMethodChannels, browserInputs, browserOutputs, type BrowserBridge } from '@workspace/shared'
import { jobMethodChannels, jobInputs, jobOutputs, type JobBridge } from '@workspace/shared'
import { mcpMethodChannels, mcpMethodInputs, mcpOutputs, type McpBridge } from '@workspace/shared'
import { taskInputs, taskOutputs, taskChannels, type TaskBridge } from '@workspace/shared'
import { webChannels, webInputs, webOutputs, type WebBridge } from '@workspace/shared'
import { scheduleMethodChannels, scheduleInputs, scheduleOutputs, type ScheduleBridge } from '@workspace/shared'
import { sessionMethodChannels, sessionInputs, sessionOutputs, type SessionBridge } from '@workspace/shared'
import { validatedMethods } from './preload-invoke.ts'

export const browserBridge: BrowserBridge = validatedMethods(browserMethodChannels, browserInputs, browserOutputs)
export const jobBridge: JobBridge = validatedMethods(jobMethodChannels, jobInputs, jobOutputs)
export const mcpBridge: McpBridge = validatedMethods(mcpMethodChannels, mcpMethodInputs, mcpOutputs)
export const taskBridge: TaskBridge = validatedMethods(taskChannels, taskInputs, taskOutputs)
export const webBridge: WebBridge = validatedMethods(webChannels, webInputs, webOutputs)
export const scheduleBridge: ScheduleBridge = validatedMethods(scheduleMethodChannels, scheduleInputs, scheduleOutputs)
export const sessionBridge: SessionBridge = validatedMethods(sessionMethodChannels, sessionInputs, sessionOutputs)
