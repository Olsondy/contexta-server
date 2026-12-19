import { AdminBreadcrumb } from '@/components/admin-breadcrumb'
import { AdminCommandSearch } from '@/components/admin-command-search'
import { Separator } from '@/components/ui/separator'
import { SidebarTrigger } from '@/components/ui/sidebar'
import type { AdminRole } from '@/modules/auth/roles'

/** 管理端固定页头：统一侧边栏触发器、面包屑和命令面板入口，与画布同底色。 */
export function AdminHeader({ role }: { role: AdminRole }) {
  return (
    <header
      data-slot="admin-header"
      className="flex h-16 shrink-0 items-center gap-3 bg-background px-4 md:gap-5 md:px-6"
    >
      <SidebarTrigger />
      <Separator
        orientation="vertical"
        aria-hidden="true"
        className="data-vertical:h-6 data-vertical:self-center"
      />
      <AdminBreadcrumb />
      <AdminCommandSearch role={role} />
    </header>
  )
}
