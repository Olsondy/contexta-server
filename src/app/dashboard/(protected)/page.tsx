import type { Metadata } from 'next'
import { OverviewDashboard } from '@/components/overview/dashboard'
import { businessDate } from '@/lib/business-calendar'
import { requireAdminPermission } from '@/modules/auth/service'
import { getOverviewService } from '@/modules/operational-overview'
import { bookUsageFilter, overviewRange } from '@/modules/operational-overview/range'

export const metadata: Metadata = { title: '运营概览' }
export default async function AdminDashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const [raw, session] = await Promise.all([
    searchParams,
    requireAdminPermission({ content: ['read'] }),
  ])
  const query = Object.fromEntries(
    Object.entries(raw).flatMap(([key, value]) =>
      typeof value === 'string' ? [[key, value]] : [],
    ),
  )
  let range = overviewRange({}),
    rangeError: string | undefined
  try {
    range = overviewRange(query)
  } catch (error) {
    rangeError = error instanceof Error ? error.message : '日期范围无效'
  }
  const books = bookUsageFilter(query)
  const data = await getOverviewService().dashboard(
    session.user.role,
    range,
    Boolean(query.refresh),
    query.books === 'open' ? books : undefined,
    query.sources === 'open',
  )
  return (
    <OverviewDashboard
      data={data}
      range={range}
      rangeError={rangeError}
      today={businessDate(new Date())}
      books={books}
      query={query}
    />
  )
}
