/** Presentational pieces of the modal sidebar search palette built on shadcn Command. */
import { useMemo, type KeyboardEvent, type ReactElement, type ReactNode, type RefObject } from 'react'
import { Folder, MessageSquare, Search, X } from 'lucide-react'
import { CommandEmpty, CommandGroup, CommandItem, CommandList } from '@workspace/ui/components/command'
import { paletteRowValue, scopeOptions, type PaletteRow, type ProjectRow, type SearchScope, type SessionRow } from './workspace-search-palette-model.ts'

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const stopCommandNavigation = (event: KeyboardEvent<HTMLButtonElement>): void => {
  if (event.key === 'Enter' || event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') event.stopPropagation()
}

const HighlightedText = ({ text, query }: { text: string; query: string }): ReactElement => {
  const parts = useMemo(() => (query ? text.split(new RegExp(`(${escapeRegExp(query)})`, 'gi')) : null), [text, query])
  return <>{parts ? parts.map((part, index) => (index % 2 === 1 ? <mark key={index}>{part}</mark> : part)) : text}</>
}

const rowIcon = (row: PaletteRow): ReactElement => (row.kind === 'session' ? <MessageSquare aria-hidden="true" /> : <Folder aria-hidden="true" />)

interface PaletteItemProps {
  row: PaletteRow
  query: string
  onActivate: (row: PaletteRow) => void
}

const PaletteItem = ({ row, query, onActivate }: PaletteItemProps): ReactElement => {
  const title = row.kind === 'session' ? row.entry.title : row.title
  const secondary = row.kind === 'session' ? (query && row.snippet ? row.snippet : '') : query ? row.path : ''
  return (
    <CommandItem value={paletteRowValue(row)} className="search-palette-result" data-search-index={row.index} onSelect={(): void => onActivate(row)}>
      <span className="search-palette-result-icon">{rowIcon(row)}</span>
      <span className="search-palette-result-copy">
        <span className="search-palette-result-titleline">
          <span className="search-palette-result-title">
            <HighlightedText text={title} query={query} />
          </span>
          <span className="search-palette-result-meta">
            <HighlightedText text={row.meta} query={query} />
          </span>
        </span>
        {secondary ? (
          <span className="search-palette-result-secondary">
            <HighlightedText text={secondary} query={query} />
          </span>
        ) : null}
      </span>
    </CommandItem>
  )
}

const PaletteGroup = ({ label, children }: { label: string; children: ReactNode }): ReactElement => (
  <div className="search-palette-group" role="group" aria-label={label}>
    <div className="search-palette-group-label">{label}</div>
    <CommandGroup className="search-palette-group-items">{children}</CommandGroup>
  </div>
)

interface PaletteResultsProps {
  sessionRows: readonly SessionRow[]
  projectRows: readonly ProjectRow[]
  query: string
  busy: boolean
  listRef: RefObject<HTMLDivElement | null>
  onActivate: (row: PaletteRow) => void
}

export const PaletteResults = ({ sessionRows, projectRows, query, busy, listRef, onActivate }: PaletteResultsProps): ReactElement => (
  <CommandList ref={listRef} label="搜索结果" className="search-palette-results">
    {sessionRows.length ? (
      <PaletteGroup label={query ? '会话' : '最近会话'}>
        {sessionRows.map((row): ReactElement => (
          <PaletteItem key={paletteRowValue(row)} row={row} query={query} onActivate={onActivate} />
        ))}
      </PaletteGroup>
    ) : null}
    {projectRows.length ? (
      <PaletteGroup label="项目">
        {projectRows.map((row): ReactElement => (
          <PaletteItem key={paletteRowValue(row)} row={row} query={query} onActivate={onActivate} />
        ))}
      </PaletteGroup>
    ) : null}
    {sessionRows.length || projectRows.length ? null : <PaletteEmpty busy={busy} />}
  </CommandList>
)

export const PaletteEmpty = ({ busy }: { busy: boolean }): ReactElement => (
  <CommandEmpty className="search-palette-empty">
    <div className="search-palette-empty-body" role="status">
      <span className="search-palette-empty-icon">{busy ? <span className="search-palette-spinner" aria-hidden="true" /> : <Search aria-hidden="true" />}</span>
      <span className="search-palette-empty-title">{busy ? '正在检索正文…' : '没有找到匹配结果'}</span>
      <span className="search-palette-empty-desc">{busy ? '正在查找匹配的标题与正文' : '试试搜索标题、正文或项目名称，或切换搜索范围'}</span>
    </div>
  </CommandEmpty>
)

interface PaletteSearchFieldProps {
  inputRef: RefObject<HTMLInputElement | null>
  query: string
  onQuery: (query: string) => void
  expanded: boolean
}

export const PaletteSearchField = ({ inputRef, query, onQuery, expanded }: PaletteSearchFieldProps): ReactElement => (
  <div className="search-palette-search">
    <Search aria-hidden="true" />
    <input
      ref={inputRef}
      role="combobox"
      aria-label="搜索会话"
      aria-haspopup="listbox"
      aria-expanded={expanded}
      aria-autocomplete="list"
      placeholder="搜索会话、项目或正文…"
      autoComplete="off"
      maxLength={500}
      value={query}
      onChange={(event): void => onQuery(event.target.value)}
    />
    <button
      type="button"
      className="search-palette-clear"
      aria-label="清空搜索"
      hidden={!query}
      onKeyDown={stopCommandNavigation}
      onClick={(): void => {
        onQuery('')
        inputRef.current?.focus({ preventScroll: true })
      }}
    >
      <X aria-hidden="true" />
    </button>
    <kbd>esc</kbd>
  </div>
)

export const PaletteScopes = ({ scope, onScope }: { scope: SearchScope; onScope: (scope: SearchScope) => void }): ReactElement => (
  <div className="search-palette-scopes" role="group" aria-label="搜索范围">
    <div className="search-palette-segmented">
      {scopeOptions.map((option): ReactElement => (
        <button key={option.value} type="button" className="search-palette-scope" aria-pressed={scope === option.value} onKeyDown={stopCommandNavigation} onClick={(): void => onScope(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  </div>
)

export const PaletteFooter = ({ summary }: { summary: string }): ReactElement => (
  <footer className="search-palette-footer">
    <span className="search-palette-hint">
      <kbd>↑</kbd>
      <kbd>↓</kbd> 选择
    </span>
    <span className="search-palette-hint">
      <kbd>↵</kbd> 打开
    </span>
    <span className="search-palette-status" role="status">
      {summary}
    </span>
  </footer>
)
