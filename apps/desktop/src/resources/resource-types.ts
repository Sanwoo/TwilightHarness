/**
 * Module: resources/resource-types
 * Responsibility: narrow resource service dependency ports shared by resource fact, task and reader modules.
 * Boundary: type-only contract declarations; no runtime behavior or storage access.
 */
import type { ConversationResources, PluginRuntime, ProfileScopeResources, TaskApi, WorkspaceResources } from '../kernel/contracts/profile.ts'

/** Resource service dependencies: profile scope, tasks, artifacts, workspace and conversation ports. */
export type ResourceResources = Pick<ProfileScopeResources, 'scope' | 'projectSnapshot'> &
  Pick<TaskApi, 'findTask' | 'readTask' | 'readTaskVersion'> &
  Pick<WorkspaceResources, 'readText' | 'readArtifact' | 'writeArtifact'> & {
    readChatImage?: WorkspaceResources['readChatImage']
    workspace?: WorkspaceResources['workspace']
    workspaceChanges?: WorkspaceResources['workspaceChanges']
    pluginHost: PluginRuntime['pluginHost']
    conversations: ConversationResources['conversations']
  }

/** Minimal presented-resource dependency subset used by task scoping and listing helpers. */
export type PresentedResources = Pick<ResourceResources, 'scope' | 'projectSnapshot' | 'findTask' | 'readTask' | 'readTaskVersion' | 'readArtifact' | 'conversations'>
