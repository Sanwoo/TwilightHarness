/**
 * Module: renderer/workbench/workspace-sidebar-header
 * Responsibility: sidebar command rows, expandable session search and the global more menu.
 * Boundary: presentational; callbacks own state transitions and navigation.
 */
import { InputGroup, InputGroupAddon, InputGroupInput } from '@workspace/ui/components/input-group'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@workspace/ui/components/dropdown-menu'
import { Blocks, Ellipsis, FolderOpen, Plus, Search } from 'lucide-react'
import { useEffect, useRef, type ReactElement, type RefObject } from 'react'
import { Link } from 'react-router'
import type { SearchView } from './sessions/session-search'

type SessionRange = 'active' | 'archived' | 'all'
const rangeLabels: Record<SessionRange, string> = { active: '未归档', archived: '已归档', all: '全部' }

const SidebarMoreMenu = ({ range, onRange, busy, onOpenProject }: { range: SessionRange; onRange: (range: SessionRange) => void; busy: boolean; onOpenProject: () => void }): ReactElement => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <button type="button" className="sidebar-command" aria-label="更多">
        <Ellipsis aria-hidden="true" />
        <span>更多</span>
        {range === 'active' ? null : <span className="sidebar-command-meta">{rangeLabels[range]}</span>}
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent side="bottom" align="start" sideOffset={4} className="sidebar-command-menu">
      <DropdownMenuLabel className="sidebar-command-menu-label">会话范围</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={range} onValueChange={(value): void => (value === 'active' || value === 'archived' || value === 'all' ? onRange(value) : undefined)}>
        <DropdownMenuRadioItem value="active">未归档</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="archived">已归档</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="all">全部</DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem disabled={busy} onSelect={(): void => onOpenProject()}>
        <FolderOpen aria-hidden="true" />
        打开项目文件夹
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
)

const SidebarSearchInput = ({ query, onQuery, onClose }: { query: string; onQuery: (query: string) => void; onClose: (restoreFocus: boolean) => void }): ReactElement => (
  <InputGroup className="sidebar-search">
    <InputGroupAddon>
      <Search aria-hidden="true" />
    </InputGroupAddon>
    <InputGroupInput
      autoFocus
      aria-label="搜索会话"
      placeholder="搜索会话或项目"
      maxLength={500}
      value={query}
      onChange={(event): void => onQuery(event.target.value)}
      onBlur={(): void => {
        if (!query.trim()) onClose(false)
      }}
      onKeyDown={(event): void => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        onQuery('')
        onClose(true)
      }}
    />
  </InputGroup>
)

const SidebarSearchStatus = ({ needle, search, resultCount, managementError }: { needle: string; search: SearchView; resultCount: number; managementError: string }): ReactElement => (
  <>
    {needle ? (
      <div className="sidebar-hint" role="status">
        <p>
          {search.busy ? '正在检索正文…' : search.error ? '正文搜索未完成，请修改查询重试。' : `正文匹配 ${resultCount} 项`}
          {search.unavailable ? ` · ${search.unavailable} 项正文不可访问` : ''}
          {search.limited ? ' · 请缩小查询' : ''}
        </p>
      </div>
    ) : null}
    {managementError ? (
      <p role="alert" className="sidebar-hint">
        {managementError}
      </p>
    ) : null}
  </>
)

interface WorkspaceSidebarHeaderProps {
  pathname: string
  query: string
  onQuery: (query: string) => void
  searchOpen: boolean
  onSearchOpenChange: (open: boolean) => void
  creatingSession: boolean
  onNewConversation: () => void
  pluginsActive: boolean
  range: SessionRange
  onRange: (range: SessionRange) => void
  busy: boolean
  onOpenProject: () => void
  needle: string
  search: SearchView
  resultCount: number
  managementError: string
  closeMobile: () => void
}

const SidebarCommands = ({
  pathname,
  query,
  onQuery,
  searchOpen,
  onSearchOpenChange,
  searchTrigger,
  onSearchOpen,
  onSearchClose,
  creatingSession,
  onNewConversation,
  pluginsActive,
  range,
  onRange,
  busy,
  onOpenProject,
  closeMobile,
}: Omit<WorkspaceSidebarHeaderProps, 'needle' | 'search' | 'resultCount' | 'managementError'> & {
  searchTrigger: RefObject<HTMLButtonElement | null>
  onSearchOpen: () => void
  onSearchClose: (restoreFocus: boolean) => void
}): ReactElement => (
  <div className="sidebar-commands" data-slot="sidebar-header">
    <button type="button" className="sidebar-command sidebar-command-primary" aria-busy={creatingSession} onClick={onNewConversation}>
      <Plus aria-hidden="true" />
      <span>新会话</span>
    </button>
    {searchOpen ? (
      <SidebarSearchInput query={query} onQuery={onQuery} onClose={onSearchClose} />
    ) : (
      <button ref={searchTrigger} type="button" className="sidebar-command" onClick={onSearchOpen}>
        <Search aria-hidden="true" />
        <span>搜索</span>
      </button>
    )}
    <Link
      viewTransition={pathname !== '/settings'}
      to="/settings?tab=plugins"
      className="sidebar-command"
      aria-current={pluginsActive ? 'page' : undefined}
      onClick={(): void => {
        onQuery('')
        onSearchOpenChange(false)
        closeMobile()
      }}
    >
      <Blocks aria-hidden="true" />
      <span>插件</span>
    </Link>
    <SidebarMoreMenu range={range} onRange={onRange} busy={busy} onOpenProject={onOpenProject} />
  </div>
)

/** Top command rows, expandable search, plugin shortcut and the global more menu. */
export const WorkspaceSidebarHeader = (props: WorkspaceSidebarHeaderProps): ReactElement => {
  const { searchOpen, onSearchOpenChange, needle, search, resultCount, managementError } = props
  const searchTrigger = useRef<HTMLButtonElement>(null)
  const restoreSearchFocus = useRef(false)
  useEffect((): void => {
    if (searchOpen || !restoreSearchFocus.current) return
    restoreSearchFocus.current = false
    searchTrigger.current?.focus()
  }, [searchOpen])
  const closeSearch = (restoreFocus: boolean): void => {
    restoreSearchFocus.current = restoreFocus
    onSearchOpenChange(false)
  }
  return (
    <>
      <SidebarCommands {...props} searchTrigger={searchTrigger} onSearchOpen={(): void => onSearchOpenChange(true)} onSearchClose={closeSearch} />
      <SidebarSearchStatus needle={searchOpen ? needle : ''} search={search} resultCount={resultCount} managementError={managementError} />
    </>
  )
}
