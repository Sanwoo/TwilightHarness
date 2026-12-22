/**
 * Module: renderer/settings/model-picker-menu
 * Responsibility: searchable grouped model popover trigger, listbox options and keyboard navigation.
 * Boundary: controlled model metadata and selection callback; catalog loading stays in model-picker-state.
 */
import type { KeyboardEvent, ReactElement } from 'react'
import { useDeferredValue, useId, useMemo, useState } from 'react'
import type { CatalogModel, ModelSelection } from '@workspace/shared/capabilities'
import { Badge } from '@workspace/ui/components/badge'
import { Button } from '@workspace/ui/components/button'
import { Input } from '@workspace/ui/components/input'
import { Popover, PopoverContent, PopoverTrigger } from '@workspace/ui/components/popover'
import { Bot, Check, ChevronDown, Search } from 'lucide-react'

/** One selectable catalog model option with provider grouping, capability metadata and route selection. */
export interface ModelPickerOption {
  value: string
  label: string
  providerId: string
  providerName: string
  modelName: string
  reasoning: boolean
  badge?: CatalogModel['badge']
  selection: ModelSelection
}

interface ModelPickerGroup {
  providerId: string
  providerName: string
  entries: { option: ModelPickerOption; index: number }[]
}

const groupModelOptions = (options: readonly ModelPickerOption[]): ModelPickerGroup[] => {
  const grouped = new Map<string, ModelPickerGroup>()
  options.forEach((option, index) => {
    const group = grouped.get(option.providerId)
    if (group) group.entries.push({ option, index })
    else grouped.set(option.providerId, { providerId: option.providerId, providerName: option.providerName, entries: [{ option, index }] })
  })
  return [...grouped.values()]
}

const ModelPickerOptionRow = ({
  id,
  option,
  selected,
  active,
  onSelect,
  onClose,
}: {
  id: string
  option: ModelPickerOption
  selected: boolean
  active: boolean
  onSelect: (selection: ModelSelection) => void
  onClose: () => void
}): ReactElement => (
  <button
    id={id}
    type="button"
    role="option"
    tabIndex={-1}
    aria-selected={selected}
    data-active={active}
    className="model-picker-option"
    onClick={(): void => {
      onSelect(option.selection)
      onClose()
    }}
  >
    <span className="model-picker-option-main">
      <span className="model-picker-option-name">{option.modelName}</span>
      {option.badge ? <Badge variant={option.badge.tone === 'danger' ? 'destructive' : 'secondary'}>{option.badge.text}</Badge> : null}
    </span>
    {option.reasoning ? <span className="model-picker-option-meta">推理</span> : null}
    {selected ? <Check aria-hidden="true" className="model-picker-option-check" /> : null}
  </button>
)

const ModelPickerGroups = ({
  listboxId,
  groups,
  value,
  activeIndex,
  onSelect,
  onClose,
}: {
  listboxId: string
  groups: readonly ModelPickerGroup[]
  value: string
  activeIndex: number
  onSelect: (selection: ModelSelection) => void
  onClose: () => void
}): ReactElement =>
  groups.length ? (
    <>
      {groups.map((group) => (
        <div key={group.providerId} role="group" aria-label={group.providerName} className="model-picker-group">
          <div className="model-picker-group-label">{group.providerName}</div>
          {group.entries.map(({ option, index }) => (
            <ModelPickerOptionRow
              key={option.value}
              id={`${listboxId}-option-${index}`}
              option={option}
              selected={value === option.value}
              active={index === activeIndex}
              onSelect={onSelect}
              onClose={onClose}
            />
          ))}
        </div>
      ))}
    </>
  ) : (
    <p className="model-picker-empty">没有匹配的模型</p>
  )

interface ModelPickerPopoverPanelProps {
  listboxId: string
  query: string
  groups: readonly ModelPickerGroup[]
  value: string
  activeIndex: number
  activeOption: ModelPickerOption | undefined
  onQueryChange: (value: string) => void
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void
  onSelect: (selection: ModelSelection) => void
  onClose: () => void
}

const ModelPickerPopoverPanel = ({ listboxId, query, groups, value, activeIndex, activeOption, onQueryChange, onKeyDown, onSelect, onClose }: ModelPickerPopoverPanelProps): ReactElement => (
  <>
    <div className="model-picker-search">
      <Search aria-hidden="true" />
      <Input
        autoFocus
        role="combobox"
        aria-label="搜索模型"
        aria-controls={listboxId}
        aria-expanded="true"
        aria-autocomplete="list"
        aria-activedescendant={activeOption ? `${listboxId}-option-${activeIndex}` : undefined}
        value={query}
        onChange={(event): void => onQueryChange(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder="搜索模型…"
        className="model-picker-search-input"
      />
    </div>
    <div id={listboxId} role="listbox" aria-label="模型列表" className="model-picker-list">
      <ModelPickerGroups listboxId={listboxId} groups={groups} value={value} activeIndex={activeOption ? activeIndex : -1} onSelect={onSelect} onClose={onClose} />
    </div>
  </>
)

const searchActions: Readonly<Record<string, 'next' | 'previous' | 'first' | 'last' | 'select'>> = {
  ArrowDown: 'next',
  ArrowUp: 'previous',
  Home: 'first',
  End: 'last',
  Enter: 'select',
}

const nextModelIndex = (action: 'next' | 'previous' | 'first' | 'last', index: number, length: number): number => {
  if (!length) return 0
  const current = Math.min(Math.max(index, 0), length - 1)
  if (action === 'first') return 0
  if (action === 'last') return length - 1
  return action === 'next' ? Math.min(current + 1, length - 1) : Math.max(current - 1, 0)
}

const handleModelPickerKey = (
  event: KeyboardEvent<HTMLInputElement>,
  filteredLength: number,
  activeIndex: number,
  activeOption: ModelPickerOption | undefined,
  onSelect: (selection: ModelSelection) => void,
  onClose: () => void,
  setActiveIndex: (update: (index: number) => number) => void,
): void => {
  const action = searchActions[event.key]
  if (!action) return
  event.preventDefault()
  if (action === 'select') {
    if (!activeOption) return
    onSelect(activeOption.selection)
    onClose()
    return
  }
  if (filteredLength) setActiveIndex((index) => nextModelIndex(action, Math.min(index, filteredLength - 1), filteredLength))
}

const useModelPickerResults = (
  options: readonly ModelPickerOption[],
  query: string,
  activeIndex: number,
): { filtered: ModelPickerOption[]; groups: ModelPickerGroup[]; safeIndex: number; activeOption: ModelPickerOption | undefined } => {
  const deferredQuery = useDeferredValue(query)
  const filtered = useMemo(() => {
    const search = deferredQuery.trim().toLowerCase()
    if (!search) return [...options]
    return options.filter((option) => `${option.providerName} ${option.modelName}`.toLowerCase().includes(search))
  }, [deferredQuery, options])
  const groups = useMemo(() => groupModelOptions(filtered), [filtered])
  const safeIndex = filtered.length ? Math.min(activeIndex, filtered.length - 1) : -1
  return { filtered, groups, safeIndex, activeOption: safeIndex >= 0 ? filtered[safeIndex] : undefined }
}

interface ModelPickerMenuProps {
  value: string
  available: ModelPickerOption | undefined
  options: ModelPickerOption[]
  disabled: boolean
  onOpenChange: (open: boolean) => void
  onSelect: (selection: ModelSelection) => void
}

/** Compact model chip that opens a searchable grouped listbox with roving active option semantics. */
export const ModelPickerMenu = ({ value, available, options, disabled, onOpenChange, onSelect }: ModelPickerMenuProps): ReactElement => {
  const listboxId = useId()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const { filtered, groups, safeIndex, activeOption } = useModelPickerResults(options, query, activeIndex)
  const handleOpenChange = (next: boolean): void => {
    setOpen(next)
    setQuery('')
    setActiveIndex(0)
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
          aria-controls={open ? listboxId : undefined}
          aria-expanded={open}
        >
          <Bot aria-hidden="true" className="model-picker-bot" />
          <span className="model-picker-chip-label">{available ? `${available.providerName} · ${available.modelName}` : '选择模型'}</span>
          <ChevronDown aria-hidden="true" className="model-picker-chevron" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className="model-picker-popover">
        <ModelPickerPopoverPanel
          listboxId={listboxId}
          query={query}
          groups={groups}
          value={value}
          activeIndex={safeIndex}
          activeOption={activeOption}
          onQueryChange={(next): void => {
            setQuery(next)
            setActiveIndex(0)
          }}
          onKeyDown={(event): void => handleModelPickerKey(event, filtered.length, activeIndex, activeOption, onSelect, (): void => handleOpenChange(false), setActiveIndex)}
          onSelect={onSelect}
          onClose={(): void => handleOpenChange(false)}
        />
      </PopoverContent>
    </Popover>
  )
}
