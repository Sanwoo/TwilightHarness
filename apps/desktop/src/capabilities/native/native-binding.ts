import type { NativeToolInput } from '@workspace/shared/capabilities'
import type { NativeService } from './native-contracts.ts'
import type { NativeBindingContext, NativeBindingOptions, NativeBindingState } from './native-binding-contracts.ts'
import { executeNativeBinding } from './native-binding-execute.ts'

const prepareNativeBinding = async (context: NativeBindingContext, binding: NativeBindingOptions, state: NativeBindingState, input: NativeToolInput): Promise<void> => {
  if (input.method !== 'getApp') return
  await context.queue.run(async (): Promise<void> => {
    await binding.guard()
    const owner = await context.session(binding.sessionId)
    state.prepared = await context.select(owner, input.params.selector, AbortSignal.any([binding.signal, owner.abort.signal]))
  })
}

/**
 * Module: capabilities/native/native-binding
 * Responsibility: per-session native tool binding with observation and screenshot checks.
 * Boundary: mutates only injected session state; OS permission checks stay in the native binding.
 */
export const createNativeBinding = (context: NativeBindingContext): NativeService['bind'] => {
  return (binding) => {
    const state: NativeBindingState = {}
    return {
      prepare: (input): Promise<void> => prepareNativeBinding(context, binding, state, input),
      execute: (input) => executeNativeBinding(context, binding, state, input),
    }
  }
}
