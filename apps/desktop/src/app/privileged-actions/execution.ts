import type { LocalInput, LocalOutput, LocalProject, LocalSnapshot } from '@workspace/shared/shell'
import { canonicalJson } from '@workspace/shared/common'
import type { ApprovalPolicyFact, ExecutionSettingsState, SetApprovalPolicy } from '@workspace/shared/tasks'
import { operationApprovals } from '../../execution/approvals/operation-approvals.ts'
import { isReadOnlyFakeSession } from '../../execution/control/legacy-fake.ts'
import { LocalOperationError } from '../../storage/local-error.ts'
import { projectFolderName, resolveDirectoryGrant } from '../../storage/local-files.ts'
import { existingProjectFolderResult } from '../../storage/project-state.ts'
import {
  approvalPolicyConfirmation,
  directoryGrantConfirmation,
  executionSettingsConfirmation,
  localPermissionsConfirmation,
  projectFolderGrantConfirmation,
  requiresApprovalPolicyConfirmation,
  requiresExecutionSettingsConfirmation,
  requiresLocalPermissionsConfirmation,
  type FileAccessReenableContext,
  type TrustedConfirmation,
} from '../../kernel/policy/index.ts'
import { guardedProfileOperation, requireConfirmation } from '../guarded-operation.ts'
import type { ProfileController } from '../profile-controller.ts'
import type { ProfileScopeResources } from '../profile-resources.ts'

export const saveExecutionSettingsGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: LocalInput<'saveExecutionSettings'>,
): Promise<ExecutionSettingsState> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      const state = resources.executionSettings()
      return {
        ...(requiresExecutionSettingsConfirmation(state.settings, input.settings) ? { request: executionSettingsConfirmation(state.settings, input.settings) } : {}),
        binding: canonicalJson({ revision: state.revision, settings: state.settings }),
      }
    },
    commit: (resources) => resources.saveExecutionSettings(input),
    driftMessage: '执行设置已变化，请刷新后重新确认。',
  })

const projectPermissionBaseline = (resources: Pick<ProfileScopeResources, 'projectSnapshot' | 'revision'>, projectId: string): string | null => {
  const project = resources.projectSnapshot(projectId)
  return project ? canonicalJson({ revision: resources.revision(), project: { id: project.id, name: project.name, permissions: project.permissions } }) : null
}

const fileAccessReenableContext = (project: Pick<LocalProject, 'grants' | 'files'>): FileAccessReenableContext => {
  const activeGrants = new Set(project.grants.filter((grant) => grant.active).map((grant) => grant.id))
  return {
    activeGrants: project.grants.filter((grant) => grant.active).map((grant) => grant.name),
    files: project.files.filter((file) => activeGrants.has(file.grantId)).map((file) => file.name),
  }
}

export const setLocalPermissionsGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: LocalInput<'setLocalPermissions'>): Promise<LocalSnapshot> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      const project = resources.projectSnapshot(input.projectId)
      if (!project) throw new Error('Unknown local project')
      const baseline = projectPermissionBaseline(resources, input.projectId)!
      return {
        ...(requiresLocalPermissionsConfirmation(project.permissions, input.permissions)
          ? { request: localPermissionsConfirmation({ id: project.id, name: project.name }, project.permissions, input.permissions, fileAccessReenableContext(project)) }
          : {}),
        binding: baseline,
      }
    },
    commit: (resources) => resources.permissions(input),
    driftMessage: '项目授权已变化，请刷新后重新确认。',
  })

export const chooseDirectoryGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: LocalInput<'chooseDirectory'>,
  choose: () => Promise<string | undefined>,
): Promise<LocalSnapshot> => {
  const planned = await controller.use((resources) => {
    resources.assertScope(input)
    const project = resources.projectSnapshot(input.projectId)
    if (!project) throw new Error('Unknown local project')
    if (resources.revision() !== input.expectedRevision) throw new Error('Project revision changed')
    return {
      project: { id: project.id, name: project.name },
      permissions: project.permissions,
      baseline: projectPermissionBaseline(resources, input.projectId)!,
      existing: fileAccessReenableContext(project),
    }
  })
  const selected = await choose()
  if (!selected)
    return controller.use((resources) => {
      resources.assertScope(input)
      return resources.snapshot()
    })
  const target = resolveDirectoryGrant(selected)
  await controller.use((resources) => {
    resources.assertScope(input)
    if (projectPermissionBaseline(resources, input.projectId) !== planned.baseline) throw new LocalOperationError('项目授权已变化，请刷新后重新确认。')
  })
  await requireConfirmation(trusted, directoryGrantConfirmation(planned.project, planned.permissions, target.root, planned.existing))
  return controller.use((resources) => {
    resources.assertScope(input)
    if (projectPermissionBaseline(resources, input.projectId) !== planned.baseline) throw new LocalOperationError('项目授权已变化，请刷新后重新确认。')
    return resources.chooseDirectory(input, async () => target.root, target)
  })
}

export const openProjectFolderGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: LocalInput<'openProjectFolder'>,
  choose: () => Promise<string | undefined>,
): Promise<LocalOutput<'openProjectFolder'>> => {
  const scopeCheck = async (): Promise<void> => {
    await controller.use((resources) => {
      resources.assertScope(input)
      if (resources.revision() !== input.expectedRevision) throw new LocalOperationError('项目列表已变化，请重新选择文件夹。')
    })
  }
  await scopeCheck()
  const selected = await choose()
  if (!selected)
    return controller.use((resources) => {
      resources.assertScope(input)
      return { outcome: 'cancelled', snapshot: resources.snapshot() }
    })
  const target = resolveDirectoryGrant(selected)
  const existing = await controller.use((resources) => {
    resources.assertScope(input)
    if (resources.revision() !== input.expectedRevision) throw new LocalOperationError('项目列表已变化，请重新选择文件夹。')
    return existingProjectFolderResult(resources.snapshot(), target.root)
  })
  if (existing) return existing
  const name = projectFolderName(target.root)
  const confirmed = await trusted.confirm(projectFolderGrantConfirmation(name, target.root))
  if (!confirmed)
    return controller.use((resources) => {
      resources.assertScope(input)
      return { outcome: 'cancelled', snapshot: resources.snapshot() }
    })
  return controller.use((resources) => {
    resources.assertScope(input)
    if (resources.revision() !== input.expectedRevision) throw new LocalOperationError('项目列表已变化，请重新选择文件夹。')
    return resources.openProjectFolder(input, async () => target.root, target)
  })
}

export const setApprovalPolicyGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: SetApprovalPolicy,
  options: { allowFakeModel?: boolean | undefined } = {},
): Promise<ApprovalPolicyFact> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      const identity = resources.conversations.identities().find((row): boolean => row.id === input.conversationId && row.projectId === input.projectId)
      if (!identity) throw new Error('Approval Session mismatch')
      const project = resources.projectSnapshot(input.projectId)
      if (!project) throw new Error('Approval Session mismatch')
      if (isReadOnlyFakeSession(resources, identity, options.allowFakeModel)) throw new LocalOperationError('演示会话仅用于开发与测试，不能继续执行。')
      const fact = operationApprovals(resources).policyForConversation(input.conversationId, input.sessionId)
      if (!fact) throw new Error('Approval policy unavailable')
      if (fact.id !== input.expectedPolicyId) throw new Error('Approval policy changed; refresh before switching')
      return {
        ...(requiresApprovalPolicyConfirmation(fact.policy, input.policy)
          ? {
              request: approvalPolicyConfirmation(input.policy, {
                projectId: input.projectId,
                projectName: project.name,
                conversationId: input.conversationId,
                sessionId: input.sessionId,
                previousPolicy: fact.policy,
              }),
            }
          : {}),
        binding: canonicalJson({ fact, projectName: project.name }),
      }
    },
    commit: (resources) => operationApprovals(resources).setPolicy(input),
    driftMessage: '会话审批策略已变化，请刷新后重新确认。',
  })
