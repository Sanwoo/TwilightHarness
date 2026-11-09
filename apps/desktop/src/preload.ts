import { browserBridge, jobBridge, mcpBridge, taskBridge, webBridge, scheduleBridge, sessionBridge } from './ipc/declarative-preload.ts'
import {
  workflowChannel,
  WorkflowListInput,
  WorkflowDirectorySchema,
  worktreeChannel,
  WorktreeInput,
  WorktreeViewSchema,
  processChannels,
  SandboxSupportSchema,
  ProcessReadInput,
  ProcessOutputSchema,
  DecideOperationApprovalInput,
  SetApprovalPolicyInput,
  OperationApprovalSchema,
  ApprovalPolicyFactSchema,
  operationApprovalChannels,
  pluginChannels,
  PluginReadInput,
  PluginWriteInput,
  PluginCatalogSchema,
  ScopeInput,
  JsonValueSchema,
  PluginManageInput,
  PluginCancelInput,
  PluginManagerViewSchema,
  PluginReceiptSchema,
  subagentDirectoryChannel,
  SubagentDirectoryInput,
  SubagentDirectorySchema,
  ConversationHistoryInput,
  ConversationContentInput,
  ConversationContentSchema,
  TaskConversationSchema,
  conversationHistoryChannel,
  conversationContentChannel,
  ReadingAnchorInput,
  ReadingAnchorResult,
  readingAnchorChannel,
  saveReadingAnchorChannel,
  copyMessageChannel,
  CopyMessageInput,
  taskStreamChannel,
  TaskStreamSchema,
  TaskStreamInput,
  taskToolsChannel,
  TaskToolsInput,
  TaskToolsSchema,
  workbenchChannel,
  workbenchDetailsChannel,
  WorkbenchDetailsInput,
  WorkbenchDetailsSchema,
  WorkbenchSnapshotSchema,
  WorkbenchSnapshotInput,
  profileChannel,
  ProfileSummarySchema,
} from '@workspace/shared'
import { nativeBridge } from './native/native-preload.ts'
import { teamBridge } from './sessions/agent-team-preload.ts'

import { speechBridge } from './speech/speech-preload.ts'
import { forgeBridge } from './forge/forge-preload.ts'

import { skillBridge } from './skills/skill-preload.ts'
import { modelBridge } from './models/model-preload.ts'
import { Type } from 'typebox'

import { runtimeResourcesBridge } from './resources/runtime-resources-preload.ts'

import { chatBridge } from './sessions/chat-preload.ts'

import { resourceBridge } from './resources/resource-preload.ts'
import { validatedInvoke, validatedSubscribe, validatedNoInput, validatedVoid } from './ipc/preload-invoke.ts'
import { onTaskStream } from './sessions/task-stream-preload.ts'
import { contextBridge, ipcRenderer } from 'electron'
import { localBridge } from './ipc/local-preload.ts'
import { channels, parseStatus, type DesktopBridge, type RuntimeStatus } from '@workspace/contracts'

if (!process.sandboxed || !process.contextIsolated) throw new Error('Preload requires sandbox and context isolation')

const bridge: DesktopBridge = {
  ...nativeBridge,
  ...speechBridge,
  ...teamBridge,
  ...forgeBridge,
  sessionWorktree: validatedInvoke(worktreeChannel, WorktreeInput, WorktreeViewSchema),
  ...jobBridge,
  getWorkflows: validatedInvoke(workflowChannel, WorkflowListInput, WorkflowDirectorySchema),
  ...scheduleBridge,
  getSandboxSupport: validatedNoInput(processChannels.support, SandboxSupportSchema),
  getProcessOutput: validatedInvoke(processChannels.read, ProcessReadInput, Type.Union([ProcessOutputSchema, Type.Null()])),
  ...runtimeResourcesBridge,
  decideOperationApproval: validatedInvoke(operationApprovalChannels.decide, DecideOperationApprovalInput, OperationApprovalSchema),
  setApprovalPolicy: validatedInvoke(operationApprovalChannels.policy, SetApprovalPolicyInput, ApprovalPolicyFactSchema),
  onPluginsChanged: validatedSubscribe(pluginChannels.changed, () => undefined),
  getPlugins: validatedInvoke(pluginChannels.catalog, ScopeInput, PluginCatalogSchema),
  getPluginManager: validatedInvoke(pluginChannels.state, ScopeInput, PluginManagerViewSchema),
  managePlugin: validatedInvoke(pluginChannels.manage, PluginManageInput, PluginReceiptSchema),
  cancelPluginOperation: validatedVoid(pluginChannels.cancel, PluginCancelInput),
  onPluginManagerChanged: validatedSubscribe(pluginChannels.managerChanged, () => undefined),
  readPluginSlot: validatedInvoke(pluginChannels.read, PluginReadInput, JsonValueSchema),
  writePluginSetting: validatedInvoke(pluginChannels.write, PluginWriteInput, JsonValueSchema),
  ...modelBridge,
  ...webBridge,
  ...mcpBridge,
  ...skillBridge,
  getSubagents: validatedInvoke(subagentDirectoryChannel, SubagentDirectoryInput, SubagentDirectorySchema),
  ...resourceBridge,
  ...browserBridge,
  ...chatBridge,
  /** Recover a scoped semantic reading position without retaining conversation text. */
  getReadingAnchor: validatedInvoke(readingAnchorChannel, ConversationHistoryInput, ReadingAnchorResult),
  /** Read and mutate only profile-bound main-owned session data. */
  ...sessionBridge,
  /** Save one bounded UI position through main-owned preferences. */
  saveReadingAnchor: validatedVoid(saveReadingAnchorChannel, ReadingAnchorInput),
  /** Read one authorized historical page without exposing blob paths. */
  getConversationHistory: validatedInvoke(conversationHistoryChannel, ConversationHistoryInput, TaskConversationSchema),
  /** Read the next bounded UTF-8 chunk of a selected long message. */
  getConversationContent: validatedInvoke(conversationContentChannel, ConversationContentInput, ConversationContentSchema),
  ...localBridge,
  /** Write bounded, user-selected text without exposing clipboard reads or browser permissions. */
  copyMessage: validatedVoid(copyMessageChannel, CopyMessageInput),
  /** Read only the selected task’s bounded, authorized transient output. */
  getTaskStream: validatedInvoke(taskStreamChannel, TaskStreamInput, TaskStreamSchema),
  onTaskStream,
  /** Read bounded tool facts only for a selected local task. */
  getTaskTools: validatedInvoke(taskToolsChannel, TaskToolsInput, TaskToolsSchema),
  /** Recover safe business projections from main-owned committed snapshots. */
  getWorkbenchSnapshot: validatedInvoke(workbenchChannel, WorkbenchSnapshotInput, WorkbenchSnapshotSchema),
  /** Load only the selected project's publication and task's authorized detail. */
  getWorkbenchDetails: validatedInvoke(workbenchDetailsChannel, WorkbenchDetailsInput, WorkbenchDetailsSchema),
  ...taskBridge,
  getProfile: validatedNoInput(profileChannel, ProfileSummarySchema),
  /** Read validated Runtime status; accepts no channel or payload. */
  getStatus: async (): Promise<RuntimeStatus> => parseStatus(await ipcRenderer.invoke(channels.status)),
  /** Start the fixed local checkpoint probe; accepts no executable input. */
  startProbe: validatedNoInput(channels.probe, Type.Void()),
  /** Subscribe to validated status values and return an exact unsubscribe. */
  onStatus: validatedSubscribe(channels.changed, (value) => parseStatus(value)),
}

contextBridge.exposeInMainWorld('harness', Object.freeze(bridge))
