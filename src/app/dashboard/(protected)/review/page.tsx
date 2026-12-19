import { redirect } from 'next/navigation'
import { requireAdminPermission } from '@/modules/auth/service'

/** Review moved into word management as the “审核队列” tab; old links keep their filters. */
export default async function ReviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  await requireAdminPermission({ content: ['read'] })
  const { wordbook, page } = await searchParams
  const next = new URLSearchParams({ tab: 'review' })
  if (typeof wordbook === 'string' && wordbook) next.set('wordbook', wordbook)
  if (typeof page === 'string' && page) next.set('page', page)
  redirect(`/dashboard/words?${next}`)
}
