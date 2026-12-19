import { Download } from 'lucide-react'
import type { Metadata } from 'next'
import { RedemptionBatchSheet } from '@/components/redemption-batch-sheet'
import { Button } from '@/components/ui/button'
import { Heading } from '@/components/ui/heading'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { addCalendarDays, businessDate } from '@/lib/business-calendar'
import { formatDateTime } from '@/lib/format'
import { requireAdminPermission } from '@/modules/auth/service'
import { membershipLabel } from '@/modules/wordbook-entitlements/domain'
import {
  createWordbookEntitlementService,
  listEntitlementWordbooks,
} from '@/modules/wordbook-entitlements/service'

export const metadata: Metadata = { title: '兑换码' }

const purposeLabels = { gift: '赠送', partner: '合作', campaign: '活动' } as const

function durationLabel(days: number | null) {
  if (days === null) return '永久'
  return `${days} 天`
}

export default async function RedemptionCodesPage() {
  const session = await requireAdminPermission({ learner: ['manage'] })
  const actor = { adminUserId: session.user.id, role: session.user.role }
  const [batches, wordbooks] = await Promise.all([
    createWordbookEntitlementService().listRedemptionBatches(actor),
    listEntitlementWordbooks(),
  ])
  return (
    <div data-slot="admin-page" className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <Heading as="h1" title="兑换码" description="兑换码只用于赠送、合作和活动，不对外销售。" />
        <RedemptionBatchSheet
          wordbooks={wordbooks}
          defaultExpiresOn={addCalendarDays(businessDate(new Date()), 90)}
        />
      </div>
      <div className="rounded-lg border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>批次</TableHead>
              <TableHead>用途</TableHead>
              <TableHead>权益</TableHead>
              <TableHead>已兑换</TableHead>
              <TableHead>兑换截止</TableHead>
              <TableHead>创建时间</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {batches.map((batch) => (
              <TableRow key={batch.batchId}>
                <TableCell className="max-w-64 whitespace-normal font-medium wrap-anywhere">
                  {batch.name}
                </TableCell>
                <TableCell>{purposeLabels[batch.purpose]}</TableCell>
                <TableCell className="whitespace-normal">
                  <p>
                    {batch.scopeType === 'allPaid'
                      ? membershipLabel(batch.durationDays)
                      : batch.wordbookName}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {durationLabel(batch.durationDays)}
                  </p>
                </TableCell>
                <TableCell className="tabular-nums">
                  {batch.redeemedCount} / {batch.codeCount}
                </TableCell>
                <TableCell className="tabular-nums text-muted-foreground">
                  {formatDateTime(batch.codesExpireAt)}
                </TableCell>
                <TableCell className="tabular-nums text-muted-foreground">
                  {formatDateTime(batch.createdAt)}
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    variant="outline"
                    size="sm"
                    render={
                      <a href={`/dashboard/redemption-codes/${batch.batchId}/codes`} download />
                    }
                  >
                    <Download aria-hidden="true" data-icon="inline-start" />
                    导出 CSV
                  </Button>
                </TableCell>
              </TableRow>
            ))}
            {!batches.length && (
              <TableRow>
                <TableCell colSpan={7} className="py-12 text-center whitespace-normal">
                  <p>暂无兑换码</p>
                  <p className="mt-2 text-sm text-muted-foreground">
                    生成后可以导出 CSV，再分发给赠送、合作或活动对象。
                  </p>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
