import { canonicalJson } from '@workspace/shared/common'
import type { TrustedConfirmation, TrustedConfirmationRequest } from '../kernel/policy/index.ts'
import type { ProfileScopePort } from '../kernel/contracts/profile.ts'
import { LocalOperationError, OperationCancelledError } from '../storage/local-error.ts'

/** A renderer-requested change is planned from current main state, optionally confirmed, then committed only if that state still matches. */
export interface GuardedInspection<Binding = string> {
  /** Present when the transition expands authority or triggers a non-reversible external effect. */
  request?: TrustedConfirmationRequest
  /** Canonical main-state snapshot compared after the prompt; never renderer-supplied. */
  binding: Binding
}

export const requireConfirmation = async (trusted: TrustedConfirmation, request: TrustedConfirmationRequest, options?: { signal?: AbortSignal }): Promise<void> => {
  if (!(await trusted.confirm(request, options))) throw new OperationCancelledError()
}

/** The operation only needs the serialized profile queue; each caller declares the resource facets it reads. */
export interface GuardedOperationController<Resources> {
  use: <T>(operation: (resources: Resources) => T | Promise<T>) => Promise<T>
}

export interface GuardedProfileOperation<Resources extends ProfileScopePort, Binding, Result> {
  controller: GuardedOperationController<Resources>
  trusted: TrustedConfirmation
  inspect: (resources: Resources) => GuardedInspection<Binding> | Promise<GuardedInspection<Binding>>
  commit: (resources: Resources, binding: Binding) => Result | Promise<Result>
  driftMessage?: string
  signal?: AbortSignal
}

/**
 * Plan under the Profile queue, prompt outside it, then re-inspect and commit atomically.
 * A transition that appeared or disappeared during the prompt is rejected as drift even when no prompt was shown.
 */
export const guardedProfileOperation = async <Resources extends ProfileScopePort, Binding, Result>({
  controller,
  trusted,
  inspect,
  commit,
  driftMessage = '状态已变化，请刷新后重新确认。',
  signal,
}: GuardedProfileOperation<Resources, Binding, Result>): Promise<Result> => {
  const planned = await controller.use((resources) => inspect(resources))
  if (planned.request) await requireConfirmation(trusted, planned.request, signal ? { signal } : undefined)
  return controller.use(async (resources) => {
    const current = await inspect(resources)
    if (Boolean(current.request) !== Boolean(planned.request) || canonicalJson(current.binding) !== canonicalJson(planned.binding)) throw new LocalOperationError(driftMessage)
    return commit(resources, current.binding)
  })
}
