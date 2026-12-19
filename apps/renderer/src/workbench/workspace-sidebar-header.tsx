/**
 * Module: renderer/workbench/workspace-sidebar-header
 * Responsibility: sidebar brand, new-session control, search input, filters and search status.
 * Boundary: presentational; callbacks own state transitions and navigation.
 */
import { InputGroup, InputGroupAddon, InputGroupInput } from '@workspace/ui/components/input-group'
import { Button } from '@workspace/ui/components/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { Search, SquarePen } from 'lucide-react'
import type { ReactElement } from 'react'
import { NavLink } from 'react-router'
import type { SearchView } from './sessions/session-search'

const SidebarFilters = ({
  range,
  onRange,
  sort,
  onSort,
}: {
  range: 'active' | 'archived' | 'all'
  onRange: (range: 'active' | 'archived' | 'all') => void
  sort: 'recent' | 'manual'
  onSort: (sort: 'recent' | 'manual') => void
}): ReactElement => (
  <div className="sidebar-filters flex gap-2 px-3 pb-2">
    <Select value={range} onValueChange={(value): void => (value === 'active' || value === 'archived' || value === 'all' ? onRange(value) : undefined)}>
      <SelectTrigger aria-label="会话范围" size="sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectItem value="active">未归档</SelectItem>
          <SelectItem value="archived">已归档</SelectItem>
          <SelectItem value="all">全部</SelectItem>
        </SelectGroup>
      </SelectContent>
    </Select>
    <Select value={sort} onValueChange={(value): void => onSort(value === 'manual' ? 'manual' : 'recent')}>
      <SelectTrigger aria-label="会话排序" size="sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectItem value="recent">最近更新</SelectItem>
          <SelectItem value="manual">手动排序</SelectItem>
        </SelectGroup>
      </SelectContent>
    </Select>
  </div>
)

const SidebarSearchStatus = ({ needle, search, resultCount, managementError }: { needle: string; search: SearchView; resultCount: number; managementError: string }): ReactElement => (
  <>
    {needle ? (
      <div className="sidebar-hint" role="status">
        <p>搜索标题、项目与本机可读历史</p>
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

/** Sidebar brand, new-session action, search input, filters and search management status. */
export const WorkspaceSidebarHeader = ({
  pathname,
  query,
  onQuery,
  creatingSession,
  onNewConversation,
  range,
  onRange,
  sort,
  onSort,
  needle,
  search,
  resultCount,
  managementError,
  closeMobile,
}: {
  pathname: string
  query: string
  onQuery: (query: string) => void
  creatingSession: boolean
  onNewConversation: () => void
  range: 'active' | 'archived' | 'all'
  onRange: (range: 'active' | 'archived' | 'all') => void
  sort: 'recent' | 'manual'
  onSort: (sort: 'recent' | 'manual') => void
  needle: string
  search: SearchView
  resultCount: number
  managementError: string
  closeMobile: () => void
}): ReactElement => (
  <>
    <div className="flex flex-col gap-2 px-3 pt-2 pb-2" data-slot="sidebar-header">
      <NavLink viewTransition={pathname !== '/'} to="/" className="brand" aria-label="Twilight Harness 首页" onClick={closeMobile}>
        <img className="brand-mark" src="./icon.png" width={24} height={24} alt="" />
        <span>Twilight</span>
      </NavLink>
      <Button variant="secondary" className="sidebar-new-chat" aria-busy={creatingSession} onClick={onNewConversation}>
        <SquarePen data-icon="inline-start" />
        新会话
      </Button>
      <InputGroup className="sidebar-search">
        <InputGroupAddon>
          <Search />
        </InputGroupAddon>
        <InputGroupInput aria-label="搜索会话" placeholder="搜索会话" maxLength={500} value={query} onChange={(event): void => onQuery(event.target.value)} />
      </InputGroup>
    </div>
    <SidebarFilters range={range} onRange={onRange} sort={sort} onSort={onSort} />
    <SidebarSearchStatus needle={needle} search={search} resultCount={resultCount} managementError={managementError} />
  </>
)
