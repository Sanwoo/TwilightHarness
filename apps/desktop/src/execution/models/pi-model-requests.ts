/** Public facade for input selection, request preparation, dispatch, completion and retry lifetime of Pi model requests. */
import { admitRequest } from './pi-model-requests-admission.ts'
import { commitMessage, credentials, dispatch, rejectOutput, requestError } from './pi-model-requests-commit.ts'
import type { ModelRequestContext, ModelRequestOptions, PiModelRequests } from './pi-model-requests-contract.ts'
import {
  createLifecycleContext,
  createRequestCompactor,
  drainModelRequests,
  prepareLoadInputs,
  prepareModelRequest,
  prepareStepInputs,
  registerCompactionListeners,
} from './pi-model-requests-inputs.ts'

/** Public request API exposed to the Pi broker for admission, dispatch, boundaries and lifecycle. */
export type { PiModelRequests } from './pi-model-requests-contract.ts'

/** Own input selection and request preparation, dispatch, completion and retry lifetime through the Broker commit callback. */
export const createPiModelRequests = (options: ModelRequestOptions): PiModelRequests => {
  const ctx: ModelRequestContext = {
    ...options,
    preparedModel: undefined,
    requestRoutes: new Map(),
    selectedInputs: new Set(),
    pendingInboxMessages: [],
    recovery: undefined,
  }
  const compactor = createRequestCompactor(ctx)
  const listeners = registerCompactionListeners(ctx, compactor)
  return {
    prepareModel: () => prepareModelRequest(ctx),
    lifecycleContext: (context, attemptId) => createLifecycleContext(ctx, context, attemptId),
    commitMessage: (operation, message) => commitMessage(ctx, operation, message),
    rejectOutput: (requestId) => rejectOutput(ctx, requestId),
    requestError: (operation) => requestError(ctx, operation),
    dispatch: (operation) => dispatch(ctx, operation),
    credentials: () => credentials(ctx),
    admit: (operation) => admitRequest(ctx, operation),
    prepareLoadInputs: () => prepareLoadInputs(ctx),
    prepareStepInputs: (allowInbox) => prepareStepInputs(ctx, allowInbox),
    recovering: () => !!ctx.recovery,
    stopObserving: (): void => {
      listeners.forEach((dispose) => dispose())
    },
    drain: () => drainModelRequests(ctx),
  }
}
