/** Shared Pi reasoning-level labels and model-specific option projection for renderer controls. */
import { supportsReasoningLevel, type ModelReasoningCapability, type ModelSelection, type PiThinkingLevel } from '@workspace/shared/capabilities'

const defaultReasoningValue = 'default'

export interface ReasoningModel {
  reasoning: boolean
  reasoningCapability?: ModelReasoningCapability | undefined
}

const levelLabels: Record<PiThinkingLevel, string> = {
  off: '关闭',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高',
}

interface ReasoningOption {
  value: string
  label: string
}

const knownReasoningLevels = (model: ReasoningModel): readonly PiThinkingLevel[] => (model.reasoning ? (model.reasoningCapability?.levels ?? []) : [])

/** Legacy models without a resolved capability keep only an already-selected explicit level visible. */
const visibleReasoningLevels = (model: ReasoningModel, selectedEffort?: PiThinkingLevel): readonly PiThinkingLevel[] => {
  const levels = knownReasoningLevels(model)
  if (!model.reasoning || model.reasoningCapability !== undefined) return levels
  return selectedEffort && !levels.includes(selectedEffort) ? [selectedEffort] : levels
}

const reasoningDefaultLabel = (model: ReasoningModel): string => (model.reasoning && model.reasoningCapability?.default ? `默认（${levelLabels[model.reasoningCapability.default]}）` : '默认')

export const reasoningOptions = (model: ReasoningModel, selectedEffort?: PiThinkingLevel): ReasoningOption[] => [
  { value: defaultReasoningValue, label: reasoningDefaultLabel(model) },
  ...visibleReasoningLevels(model, selectedEffort).map((level) => ({ value: level, label: levelLabels[level] })),
]

export const selectedReasoningValue = (selection: ModelSelection, model: ReasoningModel): string =>
  selection.reasoningEffort && visibleReasoningLevels(model, selection.reasoningEffort).includes(selection.reasoningEffort) ? selection.reasoningEffort : defaultReasoningValue

export const applyReasoningValue = (selection: ModelSelection, value: string, model: ReasoningModel): ModelSelection => {
  if (value === defaultReasoningValue) return selection.reasoningEffort === undefined ? selection : { provider: selection.provider, model: selection.model }
  const level = visibleReasoningLevels(model, selection.reasoningEffort).find((entry) => entry === value)
  if (!level || selection.reasoningEffort === level) return selection
  return { ...selection, reasoningEffort: level }
}

export const selectionNeedsReasoningNormalization = (selection: ModelSelection, model: ReasoningModel): boolean =>
  selection.reasoningEffort !== undefined && !supportsReasoningLevel(model, selection.reasoningEffort)
