import { redirect } from 'next/navigation'
import { requireAdminPermission } from '@/modules/auth/service'

/** Themes moved to the purpose and theme page (ADR 0113); old bookmarks land on its theme tab. */
export default async function SourcesPage() {
  await requireAdminPermission({ content: ['read'] })
  redirect('/dashboard/purposes-themes?tab=themes')
}
