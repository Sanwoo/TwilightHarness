/** Model option projection and stale reasoning-level normalization for automation targets. */
import { supportsReasoningLevel, type ModelReasoningCapability, type ModelSelection } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'

export interface ScheduleModelOption {
  value: string
  label: string
  selection: ModelSelection
  reasoning: boolean
  reasoningCapability?: ModelReasoningCapability
}

/** Keyed catalog models from ready catalogs that can be chosen for a new-session schedule or event trigger target. */
export const scheduleModelOptions = (models: LocalSnapshot['models'] | undefined): ScheduleModelOption[] =>
  (models?.providers ?? []).flatMap((provider) =>
    provider.hasKey && provider.catalog.status === 'ready'
      ? provider.catalog.models.map((entry) => ({
          value: JSON.stringify([provider.id, entry.id]),
          label: `${provider.name} / ${entry.name}`,
          selection: { provider: provider.id, model: entry.id },
          reasoning: entry.reasoning,
          ...(entry.reasoningCapability ? { reasoningCapability: entry.reasoningCapability } : {}),
        }))
      : [],
  )

/** Only a selection that still exists in the available catalog options may be prefilled or submitted. */
export const modelSelectionAvailable = (options: readonly ScheduleModelOption[], selection: ModelSelection | null | undefined): selection is ModelSelection =>
  !!selection && options.some((option) => option.selection.provider === selection.provider && option.selection.model === selection.model)

/** Resolve a usable fallback/saved selection and drop reasoning levels that the current model no longer offers. */
export const availableModelSelection = (models: LocalSnapshot['models'] | undefined, selection: ModelSelection | null | undefined): ModelSelection | undefined => {
  if (!selection) return undefined
  const option = scheduleModelOptions(models).find((entry) => entry.selection.provider === selection.provider && entry.selection.model === selection.model)
  if (!option) return undefined
  return selection.reasoningEffort !== undefined && !supportsReasoningLevel(option, selection.reasoningEffort) ? { provider: selection.provider, model: selection.model } : selection
}
