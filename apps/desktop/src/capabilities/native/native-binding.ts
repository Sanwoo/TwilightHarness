import type { NativeToolInput } from '@workspace/shared/capabilities'
import type { OperationApprovalScope } from '@workspace/shared/tasks'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import type { NativeService, Selection } from './native-contracts.ts'
import type { NativeBindingContext, NativeBindingOptions, NativeBindingState } from './native-binding-contracts.ts'
import { executeNativeBinding } from './native-binding-execute.ts'

const approveNativeSelection = (context: NativeBindingContext, prepared: Selection | undefined): OperationApprovalScope | undefined => {
  if (!prepared || context.allowed(prepared)) return undefined
  return {
    operation: '原生应用访问',
    target: `${prepared.value.identity.name} · ${prepared.value.bundleId ?? prepared.value.identity.executablePath ?? prepared.value.identity.id}`,
    scope: '允许此 Session 启动、观察、截图及控制此应用身份；同身份副本共享许可。持久许可请在本机权限页设置。',
    permissions: ['native:application'],
    reason: '许可按 Bundle ID（无 Bundle ID 时才按可执行路径），不认证发布者。系统辅助功能与屏幕录制权限需另行授予。',
  }
}

const prepareNativeBinding = async (context: NativeBindingContext, binding: NativeBindingOptions, state: NativeBindingState, input: NativeToolInput): Promise<void> => {
  if (input.method !== 'getApp') return
  await context.queue.run(async (): Promise<void> => {
    await binding.guard()
    const owner = await context.session(binding.sessionId)
    const selected = await context.select(owner, input.params.selector, AbortSignal.any([binding.signal, owner.abort.signal]))
    state.prepared = selected
    const grant = context.store.select((saved) => saved.applications[selected.value.identity.id])
    if (context.blocked.has(selected.value.identity.id) || (!grant?.always && grant?.sessions[binding.sessionId] === 'deny'))
      throw new ToolExecutionError('APP_ACCESS_DENIED', '用户已拒绝此应用；请勿重试或使用其他工具绕过。用户可在权限页重新授权。')
  })
}

const denyNativeBinding = async (context: NativeBindingContext, binding: NativeBindingOptions, state: NativeBindingState): Promise<void> => {
  const selected = state.prepared
  if (!selected) return
  await context.queue.run(async (): Promise<void> => {
    await context.save(selected.value.identity, (previous) => ({ ...previous, sessions: { ...previous.sessions, [binding.sessionId]: 'deny' } }))
    await context.invalidate(selected.session)
  })
}

/**
 * Module: capabilities/native/native-binding
 * Responsibility: per-session native tool binding with permission, observation and screenshot checks.
 * Boundary: mutates only injected session state; confirmation/approval belongs to app actions.
 */
export const createNativeBinding = (context: NativeBindingContext): NativeService['bind'] => {
  return (binding) => {
    const state: NativeBindingState = {}
    return {
      prepare: (input): Promise<void> => prepareNativeBinding(context, binding, state, input),
      approval: (): OperationApprovalScope | undefined => approveNativeSelection(context, state.prepared),
      denied: (): Promise<void> => denyNativeBinding(context, binding, state),
      execute: (input) => executeNativeBinding(context, binding, state, input),
    }
  }
}
