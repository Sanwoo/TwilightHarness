import { createHash } from 'node:crypto'
import type { AutomationApiSaveResult, AutomationApiSettings, LocalInput, LocalOutput, LocalProject, LocalSnapshot } from '@workspace/shared/shell'
import { AutomationApiSettingsSchema } from '@workspace/shared/shell'
import { canonicalJson, parseDto } from '@workspace/shared/common'
import { effectiveNetworkAllowlist, normalizeExecutionSettings, normalizeNetworkAllowlist, type ApprovalPolicyFact, type ExecutionSettingsState, type SetApprovalPolicy } from '@workspace/shared/tasks'
import { operationApprovals } from '../../execution/approvals/operation-approvals.ts'
import { isReadOnlyFakeSession } from '../../execution/control/legacy-fake.ts'
import { LocalOperationError } from '../../storage/local-error.ts'
import { projectFolderName, resolveDirectoryGrant } from '../../storage/local-files.ts'
import { existingProjectFolderResult } from '../../storage/project-state.ts'
import { assertProjectRemovable, removeProjectData } from '../project-removal.ts'
import { automationApiBinding } from '../../automation/api/automation-api.ts'
import {
  approvalPolicyConfirmation,
  automationApiConfirmation,
  directoryGrantConfirmation,
  executionSettingsConfirmation,
  localPermissionsConfirmation,
  networkAllowlistConfirmation,
  projectFolderGrantConfirmation,
  projectRemovalConfirmation,
  requiresApprovalPolicyConfirmation,
  requiresAutomationApiConfirmation,
  requiresExecutionSettingsConfirmation,
  requiresLocalPermissionsConfirmation,
  requiresNetworkAllowlistConfirmation,
  type FileAccessReenableContext,
  type TrustedConfirmation,
} from '../../kernel/policy/index.ts'
import { guardedProfileOperation, requireConfirmation } from '../guarded-operation.ts'
import type { ProfileController } from '../profile-controller.ts'
import type { ProfileResources, ProfileScopeResources } from '../profile-resources.ts'

export const saveExecutionSettingsGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: LocalInput<'saveExecutionSettings'>,
): Promise<ExecutionSettingsState> => {
  const settings = normalizeExecutionSettings(input.settings)
  return guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      const state = resources.executionSettings()
      return {
        ...(requiresExecutionSettingsConfirmation(state.settings, settings) ? { request: executionSettingsConfirmation(state.settings, settings) } : {}),
        binding: canonicalJson({ revision: state.revision, settings: state.settings }),
      }
    },
    commit: (resources) => resources.saveExecutionSettings({ ...input, settings }),
    driftMessage: '执行设置已变化，请刷新后重新确认。',
  })
}

const parseAutomationApiSettings = (value: unknown): AutomationApiSettings => {
  try {
    return parseDto(AutomationApiSettingsSchema, value)
  } catch {
    throw new LocalOperationError('本机触发接口端口必须为 1024-65535 的整数。')
  }
}

export const saveAutomationApiGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: LocalInput<'saveAutomationApi'>): Promise<AutomationApiSaveResult> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      const next = parseAutomationApiSettings(input.settings)
      const current = resources.automationApi.view(input)
      if (current.revision !== input.expectedRevision) throw new LocalOperationError('本机触发接口设置已变化，请刷新后重新确认。')
      const rotateToken = input.rotateToken === true
      return {
        ...(requiresAutomationApiConfirmation(current, next, rotateToken)
          ? {
              request: automationApiConfirmation({
                previous: current,
                next,
                rotateToken,
                protectedStorage: resources.automationApi.protectedStorage(),
              }),
            }
          : {}),
        binding: automationApiBinding(current),
      }
    },
    commit: (resources) => resources.automationApi.save(input),
    driftMessage: '本机触发接口设置、令牌或服务状态已变化，请刷新后重新确认。',
  })

const projectPermissionBaseline = (resources: Pick<ProfileScopeResources, 'projectSnapshot' | 'revision'>, projectId: string): string | null => {
  const project = resources.projectSnapshot(projectId)
  return project ? canonicalJson({ revision: resources.revision(), project: { id: project.id, name: project.name, permissions: project.permissions } }) : null
}

const fileAccessReenableContext = (project: Pick<LocalProject, 'grants' | 'files'>): FileAccessReenableContext => {
  const active = project.grants.filter((grant) => grant.active)
  const activeGrants = new Set(active.map((grant) => grant.id))
  return {
    activeGrants: active.map((grant) => grant.name),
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
      if (!project) throw new LocalOperationError('项目不存在或已删除，请刷新后重试。')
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

const parseNetworkAllowlist = (value: unknown): string[] => {
  try {
    return normalizeNetworkAllowlist(value)
  } catch {
    throw new LocalOperationError('网络白名单格式无效或超出限制。')
  }
}

export const setProjectNetworkAllowlistGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: LocalInput<'setProjectNetworkAllowlist'>,
): Promise<LocalSnapshot> => {
  const next = parseNetworkAllowlist(input.allowlist)
  return guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      const project = resources.projectSnapshot(input.projectId)
      if (!project) throw new LocalOperationError('项目不存在或已删除，请刷新后重试。')
      const previous = parseNetworkAllowlist(project.networkAllowlist ?? [])
      return {
        ...(requiresNetworkAllowlistConfirmation(previous, next)
          ? { request: networkAllowlistConfirmation({ scope: 'project', project: { id: project.id, name: project.name }, previous, next }) }
          : {}),
        binding: canonicalJson({ revision: resources.revision(), projectId: project.id, allowlist: previous }),
      }
    },
    commit: (resources) => resources.setProjectNetworkAllowlist({ ...input, allowlist: next }),
    driftMessage: '项目网络白名单已变化，请刷新后重新确认。',
  })
}

export const chooseDirectoryGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: LocalInput<'chooseDirectory'>,
  choose: () => Promise<string | undefined>,
): Promise<LocalSnapshot> => {
  const planned = await controller.use((resources) => {
    resources.assertScope(input)
    const project = resources.projectSnapshot(input.projectId)
    if (!project) throw new LocalOperationError('项目不存在或已删除，请刷新后重试。')
    if (resources.revision() !== input.expectedRevision) throw new LocalOperationError('项目列表已变化，请刷新后重试。')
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

const projectScheduleDigest = (resources: Pick<ProfileResources, 'scheduleStore'>, projectId: string): string => {
  const state = resources.scheduleStore.read()
  const tasks = state.tasks
    .filter((row): boolean => row.projectId === projectId)
    .map((row) => ({
      id: row.record.id,
      groupId: row.groupId,
      target: row.target,
      record: row.record,
      policy: row.policy,
      status: row.status,
      completedRuns: row.completedRuns,
      retryState: row.retryState,
      pendingLaunch: row.pendingLaunch,
    }))
  const eventTriggers = (state.eventTriggers ?? [])
    .filter((row): boolean => row.projectId === projectId)
    .map((row) => ({
      id: row.id,
      title: row.title,
      prompt: row.prompt,
      target: row.target,
      serverName: row.serverName,
      method: row.method,
      filter: row.filter,
      policy: row.policy,
      status: row.status,
      completedRuns: row.completedRuns,
      pendingLaunch: row.pendingLaunch,
    }))
  return createHash('sha256').update(canonicalJson({ tasks, eventTriggers })).digest('hex')
}

const projectRemovalInput = (
  trustedOrInput: TrustedConfirmation | LocalInput<'removeProject'>,
  input?: LocalInput<'removeProject'>,
): { input: LocalInput<'removeProject'>; fallbackTrusted: TrustedConfirmation | undefined } =>
  input ? { input, fallbackTrusted: trustedOrInput as TrustedConfirmation } : { input: trustedOrInput as LocalInput<'removeProject'>, fallbackTrusted: undefined }

/** Prefer the live Profile confirmation channel; fail closed when unavailable and never fall back in production. */
const projectRemovalTrusted = (controller: Pick<ProfileController, 'use'>, fallbackTrusted: TrustedConfirmation | undefined): TrustedConfirmation => ({
  confirm: async (request, options) => {
    let confirmation: Awaited<ReturnType<typeof controller.use<ProfileResources['confirmation']>>>
    try {
      confirmation = await controller.use((resources) => resources.confirmation)
    } catch {
      if (fallbackTrusted) return fallbackTrusted.confirm(request, options)
      throw new LocalOperationError('主窗口原生确认不可用，无法删除项目。')
    }
    if (confirmation?.available()) {
      try {
        return await confirmation.confirm(request, options)
      } catch (error: unknown) {
        throw new LocalOperationError('主窗口原生确认不可用，无法删除项目。', { cause: error })
      }
    }
    if (fallbackTrusted) return fallbackTrusted.confirm(request, options)
    throw new LocalOperationError('主窗口原生确认不可用，无法删除项目。')
  },
})

/** Permanently delete one project only after native confirmation and full quiescence precheck. */
export const removeProjectGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trustedOrInput: TrustedConfirmation | LocalInput<'removeProject'>,
  inputArg?: LocalInput<'removeProject'>,
): Promise<LocalSnapshot> => {
  const { input, fallbackTrusted } = projectRemovalInput(trustedOrInput, inputArg)
  try {
    return await guardedProfileOperation({
      controller,
      trusted: projectRemovalTrusted(controller, fallbackTrusted),
      inspect: (resources) => {
        resources.assertScope(input)
        const project = resources.projectSnapshot(input.projectId)
        if (!project) throw new LocalOperationError('项目不存在或已删除。')
        if (resources.revision() !== input.expectedRevision) throw new LocalOperationError('项目列表已变化，请刷新后重新确认。')
        assertProjectRemovable(resources, input.projectId)
        const catalog = resources.conversations.catalog()
        const sessionIds = new Set([
          ...catalog.entries.filter((row): boolean => row.projectId === input.projectId).map((row): string => row.id),
          ...resources.conversations
            .identities()
            .filter((row): boolean => row.projectId === input.projectId)
            .map((row): string => row.id),
        ])
        const scheduleState = resources.scheduleStore.read()
        const scheduleTaskCount = scheduleState.tasks.filter((row): boolean => row.projectId === input.projectId).length
        const eventTriggerCount = (scheduleState.eventTriggers ?? []).filter((row): boolean => row.projectId === input.projectId).length
        const scheduleDigest = projectScheduleDigest(resources, input.projectId)
        return {
          request: projectRemovalConfirmation({
            project: { id: project.id, name: project.name },
            ...(project.folder ? { folderPath: project.folder.path } : {}),
            sessionCount: sessionIds.size,
            scheduleTaskCount,
            eventTriggerCount,
          }),
          binding: canonicalJson({
            revision: resources.revision(),
            project,
            sessionCount: sessionIds.size,
            scheduleTaskCount,
            eventTriggerCount,
            scheduleDigest,
          }),
        }
      },
      commit: (resources) => removeProjectData(resources, input),
      driftMessage: '项目、会话或日程已变化，请刷新后重新确认。',
    })
  } catch (error: unknown) {
    if (error instanceof LocalOperationError && error.message === 'Profile lifecycle requires recovery or shutdown retry')
      throw new LocalOperationError('主窗口原生确认不可用，无法删除项目。', { cause: error })
    throw error
  }
}

export const openProjectFolderGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: LocalInput<'openProjectFolder'>,
  choose: () => Promise<string | undefined>,
): Promise<LocalOutput<'openProjectFolder'>> => {
  await controller.use((resources) => {
    resources.assertScope(input)
    if (resources.revision() !== input.expectedRevision) throw new LocalOperationError('项目列表已变化，请重新选择文件夹。')
  })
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
    const result = existingProjectFolderResult(resources.snapshot(), target.root)
    if (!result?.projectId) return undefined
    const project = resources.projectSnapshot(result.projectId)
    if (!project) throw new LocalOperationError('项目不存在或已删除。')
    return {
      result,
      project: { id: project.id, name: project.name },
      permissions: project.permissions,
      reenable: fileAccessReenableContext(project),
      baseline: projectPermissionBaseline(resources, project.id)!,
    }
  })
  if (existing) {
    if (existing.permissions.fileAccess) return existing.result
    const confirmed = await trusted.confirm(directoryGrantConfirmation(existing.project, existing.permissions, target.root, existing.reenable, 'reenable'))
    if (!confirmed)
      return controller.use((resources) => {
        resources.assertScope(input)
        return { outcome: 'cancelled', snapshot: resources.snapshot() }
      })
    return controller.use(async (resources) => {
      resources.assertScope(input)
      if (projectPermissionBaseline(resources, existing.project.id) !== existing.baseline) throw new LocalOperationError('项目授权已变化，请刷新后重新确认。')
      let current: ReturnType<typeof resolveDirectoryGrant>
      try {
        current = resolveDirectoryGrant(target.root)
      } catch (error: unknown) {
        throw new LocalOperationError('所选文件夹已变化，请重新选择文件夹。', { cause: error })
      }
      if (current.root !== target.root || current.device !== target.device || current.inode !== target.inode) throw new LocalOperationError('所选文件夹已变化，请重新选择文件夹。')
      const snapshot = await resources.permissions({
        ...input,
        projectId: existing.project.id,
        permissions: { fileAccess: true },
      })
      return { outcome: 'existing', snapshot, projectId: existing.project.id }
    })
  }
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
): Promise<ApprovalPolicyFact> => {
  const clearAllowlist = input.clearNetworkAllowlist === true
  if (clearAllowlist && input.networkAllowlist !== undefined) throw new LocalOperationError('不能同时设置和清除网络白名单。')
  const requestedAllowlist = clearAllowlist || input.networkAllowlist === undefined ? undefined : parseNetworkAllowlist(input.networkAllowlist)
  const { networkAllowlist: _rawAllowlist, ...inputRest } = input
  const nextInput: SetApprovalPolicy = clearAllowlist
    ? { ...inputRest, clearNetworkAllowlist: true }
    : requestedAllowlist !== undefined
      ? { ...inputRest, networkAllowlist: requestedAllowlist }
      : inputRest
  return guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      const identity = resources.conversations.identities().find((row): boolean => row.id === input.conversationId && row.projectId === input.projectId)
      if (!identity) throw new LocalOperationError('会话不存在或不属于此项目，请刷新会话后重试。')
      const project = resources.projectSnapshot(input.projectId)
      if (!project) throw new LocalOperationError('项目不存在或已删除，请刷新会话后重试。')
      if (isReadOnlyFakeSession(resources, identity, options.allowFakeModel)) throw new LocalOperationError('演示会话仅用于开发与测试，不能继续执行。')
      const fact = operationApprovals(resources).policyForConversation(input.conversationId, input.sessionId)
      if (!fact) throw new LocalOperationError('当前会话的审批策略不可用，请刷新后重试。')
      if (fact.id !== input.expectedPolicyId) throw new LocalOperationError('审批策略已变化，请刷新后重新选择。')
      const projectAllowlist = parseNetworkAllowlist(project.networkAllowlist ?? [])
      const previousEffective = effectiveNetworkAllowlist(projectAllowlist, fact.networkAllowlist)
      const nextEffective = clearAllowlist
        ? effectiveNetworkAllowlist(projectAllowlist)
        : requestedAllowlist !== undefined
          ? effectiveNetworkAllowlist(projectAllowlist, requestedAllowlist)
          : previousEffective
      const policyEscalation = requiresApprovalPolicyConfirmation(fact.policy, input.policy)
      const networkEscalation = requiresNetworkAllowlistConfirmation(previousEffective, nextEffective)
      const request = networkEscalation
        ? networkAllowlistConfirmation({
            scope: 'session',
            project: { id: project.id, name: project.name },
            taskId: identity.latestTaskId,
            conversationId: input.conversationId,
            sessionId: input.sessionId,
            previous: previousEffective,
            next: nextEffective,
            ...(policyEscalation ? { policyChange: { previous: fact.policy, next: input.policy } } : {}),
            ...(clearAllowlist ? { extraLines: ['将清除任务自定义白名单并恢复继承项目白名单。'] } : {}),
          })
        : policyEscalation
          ? approvalPolicyConfirmation(input.policy, {
              projectId: input.projectId,
              projectName: project.name,
              conversationId: input.conversationId,
              sessionId: input.sessionId,
              previousPolicy: fact.policy,
            })
          : undefined
      return {
        ...(request ? { request } : {}),
        binding: canonicalJson({ fact, projectName: project.name, projectNetworkAllowlist: projectAllowlist }),
      }
    },
    commit: (resources) => operationApprovals(resources).setPolicy(nextInput),
    driftMessage: '会话审批策略已变化，请刷新后重新确认。',
  })
}
