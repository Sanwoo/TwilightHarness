/**
 * Module: renderer/settings/model-picker-parts
 * Responsibility: compact model picker controls and reasoning effort chip.
 * Boundary: controlled picker controls; searchable menu lives in model-picker-menu.
 */
import type { ReactElement } from 'react'
import { useId } from 'react'
import type { ModelSelection } from '@workspace/shared/capabilities'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { ModelPickerMenu, type ModelPickerOption } from './model-picker-menu.tsx'
import { applyReasoningValue, reasoningOptions, selectedReasoningValue, type ReasoningModel } from './model-reasoning.ts'

export type { ModelPickerOption } from './model-picker-menu.tsx'

/** Inline unavailable-selection, normalization and catalog error notices for a composer picker. */
export const ModelPickerNotices = ({
  selected,
  unavailable,
  catalogError,
  error,
  normalizeError,
  onRetryNormalization,
}: {
  selected: ModelSelection | null
  unavailable: boolean
  catalogError: string
  error: string
  normalizeError: string
  onRetryNormalization: () => void
}): ReactElement => (
  <>
    {selected && unavailable ? (
      <p role="status" className="model-picker-notice">
        原模型 {selected.provider} / {selected.model} 不可用，请重新选择。
      </p>
    ) : null}
    {catalogError ? (
      <p role="alert" className="model-picker-notice">
        {catalogError}
      </p>
    ) : null}
    {error ? (
      <p role="alert" className="model-picker-notice">
        {error}
      </p>
    ) : null}
    {normalizeError ? (
      <p role="alert" className="model-picker-notice">
        {normalizeError}
        <button type="button" className="model-picker-notice-action" onClick={onRetryNormalization}>
          重试
        </button>
      </p>
    ) : null}
  </>
)

/** Model selection and compact reasoning effort controls for the picker. */
export const ModelPickerControls = ({
  value,
  available,
  options,
  selected,
  pending,
  onOpenMenu,
  onChoose,
}: {
  value: string
  available: ModelPickerOption | undefined
  options: ModelPickerOption[]
  selected: ModelSelection | null
  pending: boolean
  onOpenMenu: () => void
  onChoose: (selection: ModelSelection) => void
}): ReactElement => (
  <div className="model-picker-controls">
    <ModelPickerMenu
      value={value}
      available={available}
      options={options}
      disabled={pending || !options.length}
      onOpenChange={(open): void => {
        if (open) onOpenMenu()
      }}
      onSelect={onChoose}
    />
    {available?.reasoning && selected ? <ModelPickerReasoningField selected={selected} model={available} pending={pending} onSelect={onChoose} /> : null}
  </div>
)

/** Reasoning effort chip for the selected model's resolved Pi levels. */
const ModelPickerReasoningField = ({
  selected,
  model,
  pending,
  onSelect,
}: {
  selected: ModelSelection
  model: ReasoningModel
  pending: boolean
  onSelect: (selection: ModelSelection) => void
}): ReactElement => {
  const id = useId()
  const options = reasoningOptions(model, selected.reasoningEffort)
  return (
    <SelectControl
      id={`${id}-reasoning`}
      ariaLabel="推理强度"
      triggerSize="sm"
      triggerClassName="model-picker-reasoning-chip"
      value={selectedReasoningValue(selected, model)}
      disabled={pending}
      onValueChange={(value): void => {
        const next = applyReasoningValue(selected, value, model)
        if (next !== selected) onSelect(next)
      }}
      options={options}
    />
  )
}
