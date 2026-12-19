/**
 * Module: ui/components/sidebar
 * Responsibility: explicit component exports for the sidebar primitive family.
 * Boundary: shared UI barrel; implementation lives in sibling modules.
 */
export { Sidebar, SidebarInset, SidebarRail, SidebarTrigger } from './shell'
export { SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupAction, SidebarGroupContent, SidebarGroupLabel, SidebarHeader, SidebarInput, SidebarSeparator } from './content'
export { SidebarMenu, SidebarMenuAction, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarMenuSkeleton, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem } from './menu'
export { SidebarProvider, useSidebar } from './context'
