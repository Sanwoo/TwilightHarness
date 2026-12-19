/** Broker permission checks, capability integrity, authority gate and blocked admission handling. */
import type { CapabilityState } from '@workspace/shared/capabilities'
import type { TaskState } from '@workspace/shared/tasks'
import { browserAutomationPaused } from '../../capabilities/browser/browser-handoff.ts'
import { webToolAvailable } from '../../capabilities/web/web-tools.ts'
import { verifyConversationHistory } from '../control/conversation-execution.ts'
import { verifyInboxReferences } from '../../sessions/inbox-execution.ts'
import { sameModelRoute } from '../models/model-route-snapshot.ts'
import { blockedRunState } from './pi-boundary.ts'
import { allowedTools, initialCapabilities, verifyCapabilities, type ToolName } from './pi-capabilities.ts'
import type { PiActorState } from './pi-actor.ts'
import type { PiBrokerContext } from './pi-broker-contract.ts'
import { brokerActor, brokerRootState, brokerState, saveBrokerState } from './pi-broker-core.ts'
import { toolReply as reply } from '../tools/pi-content-tools.ts'
import type { PiReply } from '../runtime/runtime-protocol.ts'

type InheritedSubagent = NonNullable<NonNullable<NonNullable<PiBrokerContext['initialChild']>['work']>['subagent']>

/** Read permissions from the executing computer on every boundary and tool effect. */
export const brokerPermissions = (ctx: PiBrokerContext): { file: boolean; browser: boolean } => {
  const permission = ctx.resources.projectSnapshot(ctx.task.projectId)?.permissions
  const authorization = ctx.initialChild?.work?.subagent?.authorization ?? ctx.task.authorization
  return {
    file: permission?.fileAccess === true && authorization?.fileAccess !== false,
    browser:
      !!ctx.browserFactory &&
      ctx.resources.executionSettings().settings.browserEnabled === true &&
      permission?.browserAccess === true &&
      permission.fileAccess &&
      authorization?.browserAccess !== false &&
      authorization?.fileAccess !== false,
  }
}

/** Pin first use, or preserve the existing catalog exactly; never silently upgrade a restored Run. */
export const brokerCapabilities = async (ctx: PiBrokerContext): Promise<CapabilityState> => {
  await ctx.resources.mcp?.ready(ctx.signal)
  ctx.signal.throwIfAborted()
  const saved = brokerState(ctx).agent!
  let current = saved.capabilities
  try {
    if (!current) {
      if (saved.context.length) throw new Error('旧检查点没有能力版本；请保留记录并创建新任务。')
      const access = brokerPermissions(ctx)
      current = initialCapabilities(ctx.role, access.file, ctx.skills, access.browser, ctx.registry)
      const initial = current
      await saveBrokerState(ctx, (value): PiActorState => ({ ...value, agent: { ...value.agent!, capabilities: initial } }))
    }
    const access = brokerPermissions(ctx)
    verifyCapabilities(current, ctx.role, access.file, ctx.builtinSkills, access.browser, ctx.registry)
    return current
  } catch {
    ctx.signal.throwIfAborted()
    await saveBrokerState(ctx, (value): PiActorState => ({
      ...value,
      phase: 'paused',
      agent: { ...value.agent!, notice: '能力版本、技能完整性或本机权限不匹配；已保留检查点，请核验后创建新任务。' },
    }))
    throw new Error('Capability restore or integrity mismatch')
  }
}

/** Check role, current project permissions and the acknowledged request tool set independently. */
export const brokerPermits = (ctx: PiBrokerContext, name: ToolName): boolean => {
  const access = brokerPermissions(ctx)
  return webToolAvailable(name, ctx.resources.web) && allowedTools(ctx.role, access.file, access.browser, ctx.registry).includes(name) && !!brokerState(ctx).agent!.capabilities?.enabled.includes(name)
}

/** Recheck all pinned turns at admission and completion, including sources revoked during a model stream. */
export const brokerVerifyHistory = (ctx: PiBrokerContext, root: TaskState): void => {
  verifyInboxReferences(ctx.resources, root)
  if (!root.conversation) return
  verifyConversationHistory(ctx.resources, root)
}

const verifyInheritedChild = (ctx: PiBrokerContext, inherited: InheritedSubagent): void => {
  if (!inherited.authorization.modelSend) throw new Error('Child model authority not inherited')
  if (!ctx.resources.models || !sameModelRoute(ctx.resources.models.resolve(brokerState(ctx).agent.model).model, inherited.modelRoute)) throw new Error('Saved child model configuration unavailable')
}

const isGateStatusStopped = (status: PiActorState['agent']['status'], completedStep: boolean, draft: PiActorState['agent']['draft']): boolean =>
  status === 'waiting_input' || status === 'waiting_human' || (status === 'stopped' && !(completedStep && draft)) || status === 'waiting_children'

const isRootRunning = (root: TaskState, childId: string | undefined): boolean =>
  !childId ? root.phase === 'running' : root.children.some((row): boolean => row.id === childId && row.phase === 'running')

/** Check every authority boundary; only the Step receiver may continue a successfully stopped draft. */
export const brokerGate = async (ctx: PiBrokerContext, completedStep = false): Promise<void> => {
  if (ctx.signal.aborted || ctx.flags.fatal || browserAutomationPaused(ctx.resources.scope, ctx.task, ctx.childId)) throw new Error('Run stopped')
  await ctx.admit()
  const root = brokerRootState(ctx)
  const inherited = ctx.initialChild?.work?.subagent
  if (inherited && brokerState(ctx).agent.mode === 'real') verifyInheritedChild(ctx, inherited)
  brokerVerifyHistory(ctx, root)
  const saved = brokerActor(ctx, root)
  const project = ctx.resources.projectSnapshot(ctx.task.projectId)!
  if (saved.agent!.sources.some((id): boolean => !project.files.some((file): boolean => file.id === id && file.readable))) throw new Error('Previously used text authorization revoked')
  if (!isRootRunning(root, ctx.childId) || ctx.signal.aborted || saved.phase !== 'running' || isGateStatusStopped(saved.agent!.status, completedStep, saved.agent!.draft))
    throw new Error('Run stopped')
}

/** Mark an admission failure without turning a lost connection into successful completion. */
export const brokerBlocked = async (ctx: PiBrokerContext): Promise<PiReply> => {
  await saveBrokerState(ctx, blockedRunState)
  return reply('Execution blocked; no new operation started.', true, true)
}
