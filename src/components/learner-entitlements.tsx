import {
  grantEntitlementAction,
  revokeEntitlementAction,
} from '@/app/dashboard/actions/entitlements'
import { AlertConfirmButton } from '@/components/action-buttons'
import { entitlementTermsItems } from '@/components/entitlement-terms'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Field, FieldLabel } from '@/components/ui/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { formatDateTime } from '@/lib/format'
import { formatRedemptionCode } from '@/modules/wordbook-entitlements/domain'
import type { AdminEntitlementView } from '@/modules/wordbook-entitlements/service'

const sourceLabels: Record<AdminEntitlementView['source'], string> = {
  grant: '管理员发放',
  redemption: '兑换码',
  purchase: '购买',
}

function entitlementState(entitlement: AdminEntitlementView, now: Date) {
  if (entitlement.revokedAt) return { tone: 'neutral' as const, label: '已撤销' }
  if (entitlement.expiresAt && entitlement.expiresAt <= now)
    return { tone: 'neutral' as const, label: '已到期' }
  if (entitlement.startsAt > now) return { tone: 'warning' as const, label: '待生效' }
  return { tone: 'success' as const, label: '有效' }
}

function sourceDetail(entitlement: AdminEntitlementView) {
  if (entitlement.source === 'redemption' && entitlement.redemptionCode)
    return `${entitlement.redemptionBatchName ?? '兑换码'} · ${formatRedemptionCode(entitlement.redemptionCode)}`
  if (entitlement.source === 'grant') return entitlement.grantReason
  if (entitlement.source === 'purchase' && entitlement.purchaseOrderNo)
    return `订单 ${entitlement.purchaseOrderNo}${entitlement.purchaseRefundNeedsReview ? ` · 部分退款 ¥${((entitlement.purchaseRefundFen ?? 0) / 100).toFixed(2)}，待处理` : ''}`
  return null
}

export function LearnerEntitlements({
  accountId,
  entitlements,
  wordbooks,
  canManage,
  now = new Date(),
}: {
  accountId: string
  entitlements: AdminEntitlementView[]
  wordbooks: Array<{ id: string; name: string; accessTier: 'free' | 'paid' }>
  canManage: boolean
  now?: Date
}) {
  const termsItems = entitlementTermsItems(wordbooks)
  return (
    <section className="space-y-3 border-b pb-6" aria-labelledby="learner-entitlements">
      <div className="flex items-center justify-between gap-3">
        <h2 id="learner-entitlements" className="text-sm font-medium">
          词本权益
        </h2>
        {canManage ? (
          <AlertConfirmButton
            action={grantEntitlementAction.bind(null, accountId)}
            triggerLabel="发放权益"
            title="发放词本权益"
            description="会员会接在当前会员到期日之后顺延。请填写不含敏感信息的发放原因。"
            confirmLabel="确认发放"
            confirmVariant="default"
            notePlaceholder="发放原因（必填）"
            noteRequired
          >
            <Field>
              <FieldLabel htmlFor="entitlement-terms">权益</FieldLabel>
              <Select name="terms" defaultValue="quarterly" items={termsItems}>
                <SelectTrigger id="entitlement-terms">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {termsItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </AlertConfirmButton>
        ) : null}
      </div>
      {entitlements.length ? (
        <div className="overflow-hidden rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>范围</TableHead>
                <TableHead>有效期</TableHead>
                <TableHead>来源</TableHead>
                <TableHead>状态</TableHead>
                {canManage ? <TableHead className="text-right">操作</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {entitlements.map((entitlement) => {
                const state = entitlementState(entitlement, now)
                const detail = sourceDetail(entitlement)
                return (
                  <TableRow key={entitlement.entitlementId}>
                    <TableCell>
                      {entitlement.scope.type === 'allPaid'
                        ? '会员'
                        : (entitlement.wordbookName ?? '词本')}
                    </TableCell>
                    <TableCell className="tabular-nums">
                      {formatDateTime(entitlement.startsAt)} 至{' '}
                      {entitlement.expiresAt ? formatDateTime(entitlement.expiresAt) : '永久'}
                    </TableCell>
                    <TableCell className="max-w-64 whitespace-normal">
                      <p>{sourceLabels[entitlement.source]}</p>
                      {detail ? (
                        <p className="mt-1 text-xs text-muted-foreground wrap-anywhere">{detail}</p>
                      ) : null}
                    </TableCell>
                    <TableCell className="whitespace-normal">
                      <Badge variant="status">
                        <BadgeDot tone={state.tone} />
                        <BadgeLabel>{state.label}</BadgeLabel>
                      </Badge>
                      {entitlement.revokeReason ? (
                        <p className="mt-1 text-xs text-muted-foreground wrap-anywhere">
                          {entitlement.revokeReason === 'accountClosed'
                            ? '账户关闭'
                            : entitlement.revokeReason === 'purchase_refund'
                              ? '支付已全额退款'
                              : entitlement.revokeReason}
                        </p>
                      ) : null}
                    </TableCell>
                    {canManage ? (
                      <TableCell className="text-right">
                        {entitlement.revokedAt ? null : (
                          <AlertConfirmButton
                            action={revokeEntitlementAction.bind(
                              null,
                              accountId,
                              entitlement.entitlementId,
                            )}
                            triggerLabel="撤销"
                            title="撤销这条词本权益？"
                            description="撤销后不能恢复，学员需要重新取得权益；正在进行的练习可以完成。"
                            confirmLabel="确认撤销"
                            confirmVariant="destructive"
                            notePlaceholder="撤销原因（必填）"
                            noteRequired
                          />
                        )}
                      </TableCell>
                    ) : null}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">暂无词本权益</p>
      )}
    </section>
  )
}
