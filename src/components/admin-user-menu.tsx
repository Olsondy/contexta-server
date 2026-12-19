'use client'

import { ChevronsUpDown, LogOut, Palette } from 'lucide-react'
import { useFormStatus } from 'react-dom'
import { logoutAdmin } from '@/app/dashboard/actions'
import { ThemeToggle } from '@/components/theme-toggle'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'

function LogoutMenuItem() {
  const { pending } = useFormStatus()

  return (
    <DropdownMenuItem
      nativeButton
      variant="destructive"
      disabled={pending}
      className="h-8 max-md:h-12 pointer-coarse:h-12"
      render={<button type="submit" className="w-full" />}
    >
      <LogOut />
      <span>{pending ? '正在退出…' : '退出登录'}</span>
    </DropdownMenuItem>
  )
}

export function AdminUserMenu({ userName, userEmail }: { userName: string; userEmail: string }) {
  const { isMobile, state } = useSidebar()
  const collapsed = state === 'collapsed'
  const displayName = userName.trim() || '管理员'
  const displayEmail = userEmail.trim()
  const initial = Array.from(displayName)[0]

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <SidebarMenuButton
                size="lg"
                tooltip="账户菜单"
                aria-label={`${displayName}，打开账户菜单`}
              />
            }
          >
            <Avatar>
              <AvatarFallback>{initial}</AvatarFallback>
            </Avatar>
            <span data-slot="admin-user-menu-trigger" className="grid min-w-0 flex-1 gap-0.5">
              <span className="truncate font-medium leading-none">{displayName}</span>
              <span className="truncate text-xs leading-none text-muted-foreground group-hover/menu-button:text-accent-muted-foreground/80 group-active/menu-button:text-sidebar-accent-foreground/80">
                {displayEmail}
              </span>
            </span>
            <ChevronsUpDown
              aria-hidden="true"
              className="ml-auto group-data-[collapsible=icon]:hidden"
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side={collapsed && !isMobile ? 'right' : 'top'}
            align={collapsed ? 'end' : 'start'}
          >
            <div
              data-slot="admin-theme-menu-row"
              className="flex h-8 items-center gap-1.5 rounded-md px-1.5 text-sm max-md:h-12 pointer-coarse:h-12"
            >
              <Palette aria-hidden="true" className="size-4 shrink-0" />
              <span>主题</span>
              <ThemeToggle />
            </div>
            <DropdownMenuSeparator />
            <form action={logoutAdmin}>
              <LogoutMenuItem />
            </form>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
