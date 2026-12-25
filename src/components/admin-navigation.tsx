'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { adminNavigationGroups, adminSidebarDestinations } from '@/components/admin-destinations'
import {
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar'
import { SlidingHighlight } from '@/components/ui/sliding-highlight'
import { formatCompactCount } from '@/lib/format'
import type { AdminRole } from '@/modules/auth/roles'

function isNavigationItemActive(pathname: string, href: string) {
  if (href === '/dashboard') return pathname === href

  return pathname === href || pathname.startsWith(`${href}/`)
}

export function AdminNavigation({
  role,
  pendingReviewCount = 0,
}: {
  role: AdminRole
  pendingReviewCount?: number
}) {
  const pathname = usePathname()
  const destinations = adminSidebarDestinations(role)

  return (
    <SidebarContent className="relative isolate">
      <SlidingHighlight />
      {adminNavigationGroups.map((group) => {
        const items = destinations.filter((item) => item.group === group.id)
        if (!items.length) return null

        return (
          <SidebarGroup key={group.id} className={group.label ? undefined : 'pb-0'}>
            {group.label ? <SidebarGroupLabel>{group.label}</SidebarGroupLabel> : null}
            <SidebarGroupContent>
              <SidebarMenu>
                {items.map((item) => {
                  const Icon = item.icon
                  const isActive = isNavigationItemActive(pathname, item.href)
                  const reviewCount = item.id === 'words' ? pendingReviewCount : 0

                  return (
                    <SidebarMenuItem key={item.href}>
                      <SidebarMenuButton
                        data-highlight-item=""
                        className="not-data-active:not-active:hover:bg-transparent"
                        isActive={isActive}
                        tooltip={item.label}
                        render={
                          <Link href={item.href} aria-current={isActive ? 'page' : undefined} />
                        }
                      >
                        <Icon />
                        <span>{item.label}</span>
                      </SidebarMenuButton>
                      {reviewCount > 0 ? (
                        <SidebarMenuBadge className="right-2 px-0">
                          <span
                            aria-hidden="true"
                            className="flex h-5 min-w-5 items-center justify-center rounded-full border border-sidebar-border bg-card px-1.5 text-xs leading-none font-semibold text-sidebar-foreground"
                          >
                            {formatCompactCount(reviewCount)}
                          </span>
                          <span className="sr-only">审核队列中有 {reviewCount} 个版本</span>
                        </SidebarMenuBadge>
                      ) : null}
                    </SidebarMenuItem>
                  )
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )
      })}
    </SidebarContent>
  )
}
