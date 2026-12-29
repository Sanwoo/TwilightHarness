import type { LocalScopeInput } from '@workspace/shared/shell'
import { Badge } from '@workspace/ui/components/badge'
import { SidebarMenuButton, SidebarMenuItem } from '@workspace/ui/components/sidebar'
import { CalendarClock } from 'lucide-react'
import { useState, type ReactElement } from 'react'
import { NavLink, useLocation } from 'react-router'
import { desktopClient } from '../app/clients/automation.ts'
import { useVisiblePolling } from '../hooks/use-visible-polling.ts'

/** Top-level schedule management entry with a live unread inbox badge. */
export const ScheduledNavItem = ({ scope, onNavigate }: { scope: LocalScopeInput; onNavigate?: (() => void) | undefined }): ReactElement => {
  const { scopeId, generation } = scope
  const { pathname } = useLocation()
  const [unreadCount, setUnreadCount] = useState(0)
  useVisiblePolling(
    JSON.stringify([scopeId, generation]),
    1000,
    () => desktopClient.getSchedules({ scopeId, generation }),
    (directory): void => setUnreadCount(directory.unreadCount ?? 0),
    (): void => {},
  )
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild>
        <NavLink viewTransition={pathname !== '/scheduled'} to="/scheduled" onClick={(): void => onNavigate?.()}>
          <CalendarClock aria-hidden="true" />
          <span>定时任务</span>
          {unreadCount > 0 ? (
            <Badge variant="secondary" className="ml-auto min-w-5 justify-center px-1 text-[11px]" aria-label={`未读 ${unreadCount}`}>
              {unreadCount > 99 ? '99+' : unreadCount}
            </Badge>
          ) : null}
        </NavLink>
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}
