/**
 * Module: renderer/settings/model-picker-parts
 * Responsibility: compact model picker controls, reasoning effort chip and settings link.
 * Boundary: controlled picker controls; searchable menu lives in model-picker-menu.
 */
import type { ReactElement } from 'react'
import { useId } from 'react'
import type { ModelSelection } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { Settings2 } from 'lucide-react'
import { Link } from 'react-router'
import { ModelPickerMenu, type ModelPickerOption } from './model-picker-menu.tsx'
import { refreshProviderCatalogs } from './model-picker-state.ts'

export type { ModelPickerOption } from './model-picker-menu.tsx'

const reasoningEfforts = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

/** Model selection, reasoning override and settings link controls for the picker. */
export const ModelPickerControls = ({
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
    <ModelPickerMenu
      value={value}
      available={available}
      options={options}
      disabled={pending || !options.length}
      onOpenChange={(open): void => {
        if (!open || !providerIds) return
        refreshProviderCatalogs(scopeId, generation, providerIds, (): void => setError('模型目录读取未完成，请重试刷新。'))
      }}
      onSelect={onChoose}
    />
    {available?.reasoning && selected ? <ModelPickerReasoningField selected={selected} pending={pending} onSelect={onChoose} /> : null}
    {showSettingsLink ? (
      <Button asChild variant="ghost" size="sm" className="model-picker-settings">
        <Link viewTransition={pathname !== '/settings'} to="/settings?tab=models">
          <Settings2 aria-hidden="true" />
          配置模型
        </Link>
      </Button>
    ) : null}
  </div>
)

/** Reasoning effort chip for models that advertise reasoning support. */
const ModelPickerReasoningField = ({ selected, pending, onSelect }: { selected: ModelSelection; pending: boolean; onSelect: (selection: ModelSelection) => void }): ReactElement => {
  const id = useId()
  return (
    <Select
      value={selected.reasoningEffort ?? 'off'}
      disabled={pending}
      onValueChange={(value): void => {
        const effort = reasoningEfforts.find((effort) => effort === value)
        onSelect(effort && effort !== 'off' ? { ...selected, reasoningEffort: effort } : { provider: selected.provider, model: selected.model })
      }}
    >
      <SelectTrigger id={`${id}-reasoning`} aria-label="推理强度" size="sm" className="model-picker-reasoning-chip">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {reasoningEfforts.map((effort) => (
            <SelectItem key={effort} value={effort}>
              {effort === 'off' ? '推理：默认' : `推理：${effort}`}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}
