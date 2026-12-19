/**
 * Module: renderer/settings/model-picker-parts
 * Responsibility: model selection and reasoning effort controls for the conversation and settings picker.
 * Boundary: controlled fields; catalog refresh and mutation state live in the picker controller.
 */
import type { ReactElement } from 'react'
import type { CatalogModel, ModelSelection } from '@workspace/shared/capabilities'
import { Badge } from '@workspace/ui/components/badge'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { Link } from 'react-router'
import { refreshProviderCatalogs } from './model-picker-state.ts'

/** One selectable catalog model option with its display badge and route selection. */
export interface ModelPickerOption {
  value: string
  label: string
  reasoning: boolean
  badge?: CatalogModel['badge']
  selection: ModelSelection
}

const reasoningEfforts = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

/** Model selection, reasoning override and settings link controls for the picker. */
export const ModelPickerControls = ({
  id,
  pathname,
  showSettingsLink,
  value,
  available,
  options,
  selected,
  pending,
  providerIds,
  scopeId,
  generation,
  setError,
  onChoose,
}: {
  id: string
  pathname: string
  showSettingsLink: boolean
  value: string
  available: ModelPickerOption | undefined
  options: ModelPickerOption[]
  selected: ModelSelection | null
  pending: boolean
  providerIds: string
  scopeId: string
  generation: string
  setError: (error: string) => void
  onChoose: (selection: ModelSelection) => void
}): ReactElement => (
  <div className="model-picker-controls">
    <ModelPickerSelectField
      id={id}
      value={value}
      available={!!available}
      options={options}
      disabled={pending || !options.length}
      onOpenChange={(open): void => {
        if (!open || !providerIds) return
        refreshProviderCatalogs(scopeId, generation, providerIds, (): void => setError('模型目录读取未完成，请重试刷新。'))
      }}
      onSelect={onChoose}
    />
    {available?.reasoning && selected ? <ModelPickerReasoningField id={id} selected={selected} pending={pending} onSelect={onChoose} /> : null}
    {showSettingsLink ? (
      <Link className="model-picker-settings" viewTransition={pathname !== '/settings'} to="/settings?tab=models">
        配置模型与 Key
      </Link>
    ) : null}
  </div>
)

/** Model select control with catalog-driven options and selection badges. */
export const ModelPickerSelectField = ({
  id,
  value,
  available,
  options,
  disabled,
  onOpenChange,
  onSelect,
}: {
  id: string
  value: string
  available: boolean
  options: ModelPickerOption[]
  disabled: boolean
  onOpenChange: (open: boolean) => void
  onSelect: (selection: ModelSelection) => void
}): ReactElement => (
  <Field orientation="horizontal" className="model-picker-model">
    <FieldLabel htmlFor={`${id}-model`}>模型</FieldLabel>
    <Select
      value={available ? value : ''}
      disabled={disabled}
      onOpenChange={onOpenChange}
      onValueChange={(value): void => {
        const option = options.find((entry) => entry.value === value)
        if (option) onSelect(option.selection)
      }}
    >
      <SelectTrigger id={`${id}-model`} aria-label="模型" size="sm">
        <SelectValue placeholder="选择模型" />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
              {option.badge ? (
                <Badge className="ml-2 align-middle" variant={option.badge.tone === 'danger' ? 'destructive' : 'secondary'}>
                  {option.badge.text}
                </Badge>
              ) : null}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  </Field>
)

/** Reasoning effort override for models that advertise reasoning support. */
export const ModelPickerReasoningField = ({
  id,
  selected,
  pending,
  onSelect,
}: {
  id: string
  selected: ModelSelection
  pending: boolean
  onSelect: (selection: ModelSelection) => void
}): ReactElement => (
  <Field orientation="horizontal" className="model-picker-reasoning">
    <FieldLabel htmlFor={`${id}-reasoning`}>推理强度</FieldLabel>
    <Select
      value={selected.reasoningEffort ?? 'off'}
      disabled={pending}
      onValueChange={(value): void => {
        const effort = reasoningEfforts.find((effort) => effort === value)
        onSelect(effort && effort !== 'off' ? { ...selected, reasoningEffort: effort } : { provider: selected.provider, model: selected.model })
      }}
    >
      <SelectTrigger id={`${id}-reasoning`} aria-label="推理强度" size="sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {reasoningEfforts.map((effort) => (
            <SelectItem key={effort} value={effort}>
              {effort === 'off' ? '默认' : effort}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  </Field>
)
