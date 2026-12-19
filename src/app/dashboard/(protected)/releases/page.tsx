import { redirect } from 'next/navigation'
import { requireAdminPermission } from '@/modules/auth/service'
import { findReleaseWordbookId } from '@/modules/content/release/wordbook-publishing'

/** Publishing moved into each wordbook (ADR 0056); old links land on the wordbook or its history. */
export default async function ReleasesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const session = await requireAdminPermission({ content: ['read'] })
  const { release } = await searchParams
  const wordbookId =
    typeof release === 'string'
      ? await findReleaseWordbookId(release, {
          adminUserId: session.user.id,
          role: session.user.role,
        })
      : null
  redirect(wordbookId ? `/dashboard/wordbooks/${wordbookId}?history=1` : '/dashboard/wordbooks')
}
