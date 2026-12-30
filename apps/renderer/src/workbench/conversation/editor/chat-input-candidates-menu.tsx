/**
 * Module: renderer/workbench/conversation/editor/chat-input-candidates-menu
 * Responsibility: render the accessible chat candidate popup and its option list outside Lexical's listbox.
 * Boundary: presentational only; selection and dismissal stay owned by the editor behavior.
 */
import type { ReactElement } from 'react'
import { Popover, PopoverAnchor, PopoverContent } from '@workspace/ui/components/popover'
import { Button } from '@workspace/ui/components/button'
import { Skeleton } from '@workspace/ui/components/skeleton'
import type { Candidate, Choice, Trigger } from './chat-input-candidates'

interface CandidateOptionsProps {
  anchor: { readonly current: HTMLElement | null }
  listId: string
  trigger: Trigger | null
  choices: Choice[]
  options: Candidate[]
  querying: boolean
  selectedIndex: number | null
  onSelect: (option: Candidate) => void
  onHighlight: (index: number) => void
}

const CandidateOptions = ({ anchor, listId, trigger, choices, options, querying, selectedIndex, onSelect, onHighlight }: CandidateOptionsProps): ReactElement => (
  <div
    id={listId}
    role="group"
    aria-label={trigger?.kind === '@' ? '引用候选' : '命令菜单'}
    ref={(element): void => {
      // Radix portals the options outside Lexical's listbox; preserve its accessible ownership.
      if (element) anchor.current?.setAttribute('aria-owns', listId)
      else anchor.current?.removeAttribute('aria-owns')
    }}
  >
    {options.map((option, index): ReactElement => (
      <Button
        key={option.key}
        id={`typeahead-item-${index}`}
        ref={(element) => option.setRefElement(element)}
        type="button"
        role="option"
        aria-selected={index === selectedIndex}
        variant={index === selectedIndex ? 'secondary' : 'ghost'}
        className="chat-candidate"
        onMouseDown={(event): void => event.preventDefault()}
        onMouseEnter={() => onHighlight(index)}
        onClick={(): void => onSelect(option)}
      >
        <span className="truncate">{option.choice.label}</span>
        <small>{option.choice.detail}</small>
      </Button>
    ))}
    {!choices.length && !querying ? <p className="text-muted-foreground py-2 text-sm">没有可用候选</p> : null}
    {!choices.length && querying ? (
      <div role="status" aria-label="正在查询已授权来源…" aria-busy="true" className="flex flex-col gap-1 py-2">
        <Skeleton className="h-12 w-full rounded-md" aria-hidden="true" />
        <Skeleton className="h-12 w-full rounded-md" aria-hidden="true" />
      </div>
    ) : null}
  </div>
)

interface CandidateMenuProps extends Omit<CandidateOptionsProps, 'onSelect' | 'onHighlight'> {
  disabled: boolean
  selectOptionAndCleanUp: (option: Candidate) => void
  setHighlightedIndex: (index: number) => void
  onDismiss: () => void
}

/** Show the candidate popover anchored to the editor while keeping option ownership on the anchor. */
export const CandidateMenu = ({
  anchor,
  listId,
  trigger,
  choices,
  options,
  querying,
  selectedIndex,
  disabled,
  selectOptionAndCleanUp,
  setHighlightedIndex,
  onDismiss,
}: CandidateMenuProps): ReactElement => (
  <Popover
    open={!!trigger && !disabled}
    onOpenChange={(open): void => {
      if (!open) onDismiss()
    }}
  >
    <PopoverAnchor asChild>
      <span className="chat-menu-anchor" />
    </PopoverAnchor>
    <PopoverContent
      className="chat-candidates"
      side="top"
      align="start"
      collisionPadding={12}
      onOpenAutoFocus={(event): void => event.preventDefault()}
      onCloseAutoFocus={(event): void => event.preventDefault()}
    >
      <p className="text-muted-foreground text-xs">{trigger?.kind === '@' ? '本机已授权范围 · ↑↓ 选择 · Enter 插入' : '↑↓ 选择 · Enter 确认 · Esc 关闭'}</p>
      <CandidateOptions
        anchor={anchor}
        listId={listId}
        trigger={trigger}
        choices={choices}
        options={options}
        querying={querying}
        selectedIndex={selectedIndex}
        onSelect={selectOptionAndCleanUp}
        onHighlight={setHighlightedIndex}
      />
    </PopoverContent>
  </Popover>
)
