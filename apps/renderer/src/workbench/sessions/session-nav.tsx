/**
 * Module: renderer/workbench/sessions/session-nav
 * Responsibility: one session row with pin/search markers and management actions.
 * Boundary: presentational; parent owns navigation and reveal state.
 */
import type { SessionAction, SessionEntry } from '@workspace/shared/sessions'
import { Pin } from 'lucide-react'
import type { ReactElement } from 'react'
import { SidebarMenuSubButton, SidebarMenuSubItem } from '@workspace/ui/components/sidebar'
import { SessionActions } from './session-actions.tsx'

/** One session row inside an expanded project, including pin/search markers and management actions. */
export const SessionNavItem = ({
  entry,
  active,
  searching,
  snippet,
  onOpen,
  onDelete,
  act,
}: {
  entry: SessionEntry
  active: boolean
  searching: boolean
  snippet: string | undefined
  onOpen: () => void
  onDelete: () => void
  act: (action: SessionAction) => Promise<void>
}): ReactElement => {
  const status = entry.unread ? '未读完成' : entry.status
  const detail = [status !== entry.title ? status : '', entry.archived ? '已归档' : ''].filter(Boolean).join(' · ')
  return (
    <SidebarMenuSubItem key={entry.id} data-session-id={entry.id} data-search={searching && !!snippet} className="session-nav-item">
      <SidebarMenuSubButton asChild className="session-nav-button" isActive={active}>
        <button
          type="button"
          aria-label={entry.title}
          aria-describedby={detail || entry.pinned ? `session-meta-${entry.id}` : undefined}
          title={detail ? `${entry.title} · ${detail}` : entry.title}
          onClick={onOpen}
        >
          <span className="session-nav-text">
            <span className="session-title">
              {entry.unread ? <span className="session-unread-dot" aria-hidden="true" /> : null}
              {entry.pinned ? <Pin aria-label="已置顶" /> : null}
              <span className="truncate">{entry.title}</span>
            </span>
            {detail || entry.pinned ? (
              <small id={`session-meta-${entry.id}`}>
                {entry.pinned ? <span className="sr-only">已置顶 </span> : null}
                {detail}
              </small>
            ) : null}
            {searching && snippet ? <small className="session-snippet">{snippet}</small> : null}
          </span>
        </button>
      </SidebarMenuSubButton>
      <SessionActions entry={entry} act={act} onDelete={onDelete} />
    </SidebarMenuSubItem>
  )
}
