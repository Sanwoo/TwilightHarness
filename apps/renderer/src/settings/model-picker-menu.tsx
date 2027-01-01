/**
 * Module: renderer/settings/model-picker-menu
 * Responsibility: searchable grouped model popover trigger backed by the upstream Command primitive.
 * Boundary: controlled model metadata and selection callback; catalog loading stays in model-picker-state.
 */
import type { ReactElement } from 'react'
import { useState } from 'react'
import type { CatalogModel, ModelReasoningCapability, ModelSelection } from '@workspace/shared/capabilities'
import { Badge } from '@workspace/ui/components/badge'
import { Button } from '@workspace/ui/components/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@workspace/ui/components/command'
import { Popover, PopoverContent, PopoverTrigger } from '@workspace/ui/components/popover'
import { ChevronDown } from 'lucide-react'

/** One selectable catalog model option with provider grouping, capability metadata and route selection. */
export interface ModelPickerOption {
  value: string
  label: string
  providerId: string
  providerName: string
  modelName: string
  reasoning: boolean
  reasoningCapability?: ModelReasoningCapability
  badge?: CatalogModel['badge']
  selection: ModelSelection
}

interface ModelPickerGroup {
  providerId: string
  providerName: string
  entries: ModelPickerOption[]
}

const groupModelOptions = (options: readonly ModelPickerOption[]): ModelPickerGroup[] => {
  const grouped = new Map<string, ModelPickerGroup>()
  options.forEach((option) => {
    const group = grouped.get(option.providerId)
    if (group) group.entries.push(option)
    else grouped.set(option.providerId, { providerId: option.providerId, providerName: option.providerName, entries: [option] })
  })
  return [...grouped.values()]
}

interface ModelPickerMenuProps {
  value: string
  available: ModelPickerOption | undefined
  options: ModelPickerOption[]
  disabled: boolean
  onOpenChange: (open: boolean) => void
  onSelect: (selection: ModelSelection) => void
}

const ModelPickerOptions = ({
  groups,
  value,
  onSelect,
  onClose,
}: {
  groups: readonly ModelPickerGroup[]
  value: string
  onSelect: (selection: ModelSelection) => void
  onClose: () => void
}): ReactElement => (
  <CommandList label="模型列表" className="model-picker-list">
    <CommandEmpty className="model-picker-empty">没有匹配的模型</CommandEmpty>
    {groups.map((group) => (
      <CommandGroup key={group.providerId} heading={group.providerName} value={group.providerId} className="model-picker-group">
        {group.entries.map((option) => {
          const selected = value === option.value
          return (
            <CommandItem
              key={option.value}
              value={option.value}
              keywords={[option.providerId, option.providerName, option.modelName]}
              className="model-picker-option"
              aria-current={selected ? 'true' : undefined}
              onSelect={(): void => {
                onSelect(option.selection)
                onClose()
              }}
            >
              <span className="model-picker-option-main">
                <span className="model-picker-option-name">{option.modelName}</span>
                {option.badge ? <Badge variant={option.badge.tone === 'danger' ? 'destructive' : 'secondary'}>{option.badge.text}</Badge> : null}
              </span>
              {option.reasoning ? <span className="model-picker-option-meta">推理</span> : null}
            </CommandItem>
          )
        })}
      </CommandGroup>
    ))}
  </CommandList>
)

const ModelPickerMenuPanel = ({
  query,
  onQueryChange,
  onEscape,
  groups,
  value,
  onSelect,
  onClose,
}: {
  query: string
  onQueryChange: (query: string) => void
  onEscape: () => void
  groups: readonly ModelPickerGroup[]
  value: string
  onSelect: (selection: ModelSelection) => void
  onClose: () => void
}): ReactElement => (
  <PopoverContent align="start" sideOffset={6} className="model-picker-popover">
    <Command label="搜索模型" shouldFilter className="model-picker-command">
      <CommandInput
        autoFocus
        aria-label="搜索模型"
        placeholder="搜索模型…"
        value={query}
        onValueChange={onQueryChange}
        onKeyDown={(event): void => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          onEscape()
        }}
        className="model-picker-search-input"
      />
      <ModelPickerOptions groups={groups} value={value} onSelect={onSelect} onClose={onClose} />
    </Command>
  </PopoverContent>
)

/** Compact model chip that opens a searchable grouped Command list with keyboard selection. */
export const ModelPickerMenu = ({ value, available, options, disabled, onOpenChange, onSelect }: ModelPickerMenuProps): ReactElement => {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const groups = groupModelOptions(options)
  const handleOpenChange = (next: boolean): void => {
    setOpen(next)
    setQuery('')
    if (next) onOpenChange(true)
  }
  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="model-picker-chip"
          disabled={disabled}
          aria-label={available ? `模型：${available.providerName} ${available.modelName}` : '选择模型'}
          aria-haspopup="listbox"
          aria-expanded={open}
        >
          <span className="model-picker-chip-label">
            {available ? (
              <>
                <span className="model-picker-chip-provider">{available.providerName}</span>
                <span aria-hidden="true"> / </span>
                <span>{available.modelName}</span>
              </>
            ) : (
              '选择模型'
            )}
          </span>
          <ChevronDown aria-hidden="true" className="model-picker-chevron" />
        </Button>
      </PopoverTrigger>
      <ModelPickerMenuPanel
        query={query}
        onQueryChange={setQuery}
        onEscape={(): void => handleOpenChange(false)}
        groups={groups}
        value={value}
        onSelect={onSelect}
        onClose={(): void => handleOpenChange(false)}
      />
    </Popover>
  )
}
