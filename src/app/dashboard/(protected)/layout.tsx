import Link from 'next/link'
import { redirect } from 'next/navigation'
import { AdminHeader } from '@/components/admin-header'
import { AdminNavigation } from '@/components/admin-navigation'
import { AdminUserMenu } from '@/components/admin-user-menu'
import { BrandMark } from '@/components/brand-mark'
import {
  Sidebar,
  SidebarFooter,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from '@/components/ui/sidebar'
import { TooltipProvider } from '@/components/ui/tooltip'
import { getOptionalAdminSession } from '@/modules/auth/service'
import { countReviewQueue } from '@/modules/content/service'

export default async function ProtectedAdminLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const session = await getOptionalAdminSession()
  if (!session) redirect('/login')
  const pendingReviewCount = await countReviewQueue({
    adminUserId: session.user.id,
    role: session.user.role,
  })

  return (
    <TooltipProvider delay={400}>
      <SidebarProvider style={{ '--sidebar-width': '14rem' } as React.CSSProperties}>
        <Sidebar collapsible="icon">
          <SidebarHeader>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  size="lg"
                  tooltip="返回概览"
                  render={<Link href="/dashboard" aria-label="Edition Loom 管理概览" />}
                >
                  <span
                    data-slot="admin-brand-mark"
                    className="flex aspect-square size-8 shrink-0 items-center justify-center"
                  >
                    <BrandMark />
                  </span>
                  <span className="grid flex-1 text-left leading-tight">
                    <span className="truncate font-brand text-sm font-bold">Edition Loom</span>
                    <span className="truncate text-xs text-muted-foreground group-hover/menu-button:text-accent-muted-foreground/80 group-active/menu-button:text-sidebar-accent-foreground/80">
                      Content Operations Studio
                    </span>
                  </span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarHeader>
          <AdminNavigation role={session.user.role} pendingReviewCount={pendingReviewCount} />
          <SidebarFooter>
            <AdminUserMenu userName={session.user.name} userEmail={session.user.email} />
          </SidebarFooter>
        </Sidebar>
        <SidebarInset className="min-w-0 has-[[data-layout=workspace]]:h-dvh has-[[data-layout=workspace]]:min-h-0 has-[[data-layout=workspace]]:overflow-hidden">
          <AdminHeader role={session.user.role} />
          <div
            data-slot="admin-content"
            className="m-3 flex min-w-0 flex-1 flex-col gap-4 overflow-clip rounded-xl bg-card p-4 text-card-foreground shadow-admin-content has-[[data-layout=workspace]]:min-h-0 has-[[data-layout=workspace]]:overflow-hidden has-[[data-layout=workspace]]:p-0 md:m-4 md:p-6 md:has-[[data-layout=workspace]]:p-0"
          >
            {children}
          </div>
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  )
}
