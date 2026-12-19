import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { requireAdminPermission } from '@/modules/auth/service'

export const metadata: Metadata = { title: '学员详情' }

/** Preserve existing account links while using the list's URL-addressable detail Sheet. */
export default async function LearnerDetailPage({
  params,
}: {
  params: Promise<{ accountId: string }>
}) {
  await requireAdminPermission({ learner: ['read'] })
  const { accountId } = await params
  redirect(`/dashboard/learners?${new URLSearchParams({ account: accountId })}`)
}
