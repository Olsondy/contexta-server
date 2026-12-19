import { z } from 'zod'
import { apiError } from '@/lib/api-response'
import { formatDateTime } from '@/lib/format'
import { createRequestId } from '@/lib/request-id'
import { hasAdminPermission } from '@/modules/auth/roles'
import { getOptionalAdminSession } from '@/modules/auth/service'
import { formatRedemptionCode } from '@/modules/wordbook-entitlements/domain'
import { createWordbookEntitlementService } from '@/modules/wordbook-entitlements/service'

export const runtime = 'nodejs'

/** CSV of one batch's codes for distribution; a BOM keeps Excel on UTF-8. */
export async function GET(_request: Request, context: { params: Promise<{ batchId: string }> }) {
  const session = await getOptionalAdminSession()
  if (!session) return apiError('UNAUTHORIZED', '管理员会话已失效，请重新登录。', 401)
  if (!hasAdminPermission(session.user.role, { learner: ['manage'] }))
    return apiError('INSUFFICIENT_PERMISSION', '当前角色无权导出兑换码。', 403)
  const { batchId } = await context.params
  if (!z.uuid().safeParse(batchId).success) return apiError('NOT_FOUND', '批次不存在', 404)
  const batch = await createWordbookEntitlementService()
    .listBatchCodes(
      { adminUserId: session.user.id, role: session.user.role, requestId: createRequestId() },
      batchId,
    )
    .catch(() => null)
  if (!batch) return apiError('NOT_FOUND', '批次不存在', 404)
  const lines = [
    '兑换码,状态,兑换时间',
    ...batch.codes.map((code) =>
      [
        formatRedemptionCode(code.code),
        code.redeemedAt ? '已兑换' : '未使用',
        code.redeemedAt ? formatDateTime(code.redeemedAt) : '',
      ].join(','),
    ),
  ]
  return new Response(`﻿${lines.join('\r\n')}\r\n`, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="redemption-codes-${batchId}.csv"`,
      'Cache-Control': 'private, no-store',
    },
  })
}
