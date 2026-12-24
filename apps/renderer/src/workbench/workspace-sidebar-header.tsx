/**
 * Module: renderer/workbench/workspace-sidebar-header
 * Responsibility: sidebar command rows, search palette trigger and the global more menu.
 * Boundary: presentational; callbacks own state transitions and navigation.
 */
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
import type { ReactElement } from 'react'
import { Link } from 'react-router'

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

interface WorkspaceSidebarHeaderProps {
  pathname: string
  searchOpen: boolean
  onSearchOpen: () => void
  onSearchClose: () => void
  creatingSession: boolean
  onNewConversation: () => void
  pluginsActive: boolean
  range: SessionRange
  onRange: (range: SessionRange) => void
  busy: boolean
  onOpenProject: () => void
  managementError: string
  closeMobile: () => void
}

/** Top command rows, search palette trigger, plugin shortcut and the global more menu. */
export const WorkspaceSidebarHeader = ({
  pathname,
  searchOpen,
  onSearchOpen,
  onSearchClose,
  creatingSession,
  onNewConversation,
  pluginsActive,
  range,
  onRange,
  busy,
  onOpenProject,
  managementError,
  closeMobile,
}: WorkspaceSidebarHeaderProps): ReactElement => (
  <>
    <div className="sidebar-commands" data-slot="sidebar-header">
      <button type="button" className="sidebar-command sidebar-command-primary" aria-busy={creatingSession} onClick={onNewConversation}>
        <Plus aria-hidden="true" />
        <span>新会话</span>
      </button>
      <button type="button" className="sidebar-command sidebar-search-trigger" data-sidebar-search-trigger aria-haspopup="dialog" aria-expanded={searchOpen} onClick={onSearchOpen}>
        <Search aria-hidden="true" />
        <span>搜索</span>
      </button>
      <Link
        viewTransition={pathname !== '/settings'}
        to="/settings?tab=plugins"
        className="sidebar-command"
        aria-current={pluginsActive ? 'page' : undefined}
        onClick={(): void => {
          onSearchClose()
          closeMobile()
        }}
      >
        <Blocks aria-hidden="true" />
        <span>插件</span>
      </Link>
      <SidebarMoreMenu range={range} onRange={onRange} busy={busy} onOpenProject={onOpenProject} />
    </div>
    {managementError ? (
      <p role="alert" className="sidebar-hint">
        {managementError}
      </p>
    ) : null}
  </>
)
