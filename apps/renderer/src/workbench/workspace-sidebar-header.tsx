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
  projectsLoaded: boolean
  hasProjects: boolean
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
  closeMobile: () => void
}

/** Top command rows, search palette trigger, plugin shortcut and the global more menu. */
export const WorkspaceSidebarHeader = ({
  projectsLoaded,
  hasProjects,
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
  closeMobile,
}: WorkspaceSidebarHeaderProps): ReactElement => (
  <>
    <div className="sidebar-commands" data-slot="sidebar-header">
      {!projectsLoaded ? (
        <button type="button" className="sidebar-command sidebar-command-primary" disabled aria-busy="true">
          <Plus aria-hidden="true" />
          <span>新会话</span>
        </button>
      ) : hasProjects ? (
        <button type="button" className="sidebar-command sidebar-command-primary" aria-busy={creatingSession} onClick={onNewConversation}>
          <Plus aria-hidden="true" />
          <span>新会话</span>
        </button>
      ) : (
        <button type="button" className="sidebar-command sidebar-command-primary" disabled={busy} aria-busy={busy} onClick={onNewConversation}>
          <FolderOpen aria-hidden="true" />
          <span>打开文件夹</span>
        </button>
      )}
      <button type="button" className="sidebar-command sidebar-search-trigger" data-sidebar-search-trigger aria-haspopup="dialog" aria-expanded={searchOpen} onClick={onSearchOpen}>
        <Search aria-hidden="true" />
        <span>搜索</span>
      </button>
      <Link
        viewTransition={!pluginsActive}
        to="/plugins"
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
  </>
)
