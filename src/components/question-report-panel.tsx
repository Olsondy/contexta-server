import { MessageSquareWarning } from 'lucide-react'
import Link from 'next/link'
import { disposeQuestionReportAction } from '@/app/dashboard/actions/question-reports'
import { AlertConfirmButton } from '@/components/action-buttons'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Field, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { formatDateTime } from '@/lib/format'
import type { AdminQuestionReport } from '@/modules/question-reports/admin-service'
import { questionReportCategoryLabels } from '@/modules/question-reports/domain'

function learnerLabel(accountId: string | null) {
  return accountId ? `学员 ${accountId.slice(0, 4)}…${accountId.slice(-4)}` : '已注销学员'
}

function ReportBody({ report }: { report: AdminQuestionReport }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-sm font-semibold">{questionReportCategoryLabels[report.category]}</span>
      <p
        className={`text-sm leading-7 wrap-anywhere ${report.note ? '' : 'text-muted-foreground'}`}
      >
        {report.note ?? '未填写说明'}
      </p>
      <p className="flex flex-wrap gap-x-2.5 text-xs text-muted-foreground">
        <span>{learnerLabel(report.accountId)}</span>
        <time className="tabular-nums" dateTime={report.createdAt.toISOString()}>
          {formatDateTime(report.createdAt)}
        </time>
        <span>针对 v{report.revisionNumber}</span>
      </p>
    </div>
  )
}

function DisposeButton({
  report,
  wordId,
  result,
}: {
  report: AdminQuestionReport
  wordId: string
  result: 'confirmed' | 'dismissed'
}) {
  const label = result === 'confirmed' ? '属实' : '无效'
  // Confirming is the primary outcome; dismissing reads like archive and delete.
  const variant = result === 'confirmed' ? 'default' : 'destructive'
  return (
    <AlertConfirmButton
      action={disposeQuestionReportAction.bind(null, report.reportId, wordId, result)}
      triggerLabel={label}
      title={`标记为${label}`}
      description={`${questionReportCategoryLabels[report.category]}${report.note ? `：${report.note}` : ''}`}
      confirmLabel="确认"
      triggerVariant={variant}
      confirmVariant={variant}
    >
      <Field>
        <FieldLabel htmlFor={`disposition-${report.reportId}-${result}`}>
          处置说明（可选）
        </FieldLabel>
        <Textarea
          id={`disposition-${report.reportId}-${result}`}
          name="note"
          maxLength={200}
          placeholder="例如：已在新版本修正答案"
        />
      </Field>
    </AlertConfirmButton>
  )
}

/**
 * Learner reports for one practice question (ADR 0094), across the content line's Revisions.
 * Approvers confirm or dismiss each open report; handled reports collapse below.
 */
export function QuestionReportPanel({
  reports,
  wordId,
  viewedRevisionId,
  viewedRevisionNumber,
  canDispose,
  revisionHref,
}: {
  reports: AdminQuestionReport[]
  wordId: string
  viewedRevisionId: string
  viewedRevisionNumber: number
  canDispose: boolean
  revisionHref: (revisionId: string) => string
}) {
  if (reports.length === 0) return null
  const open = reports.filter((report) => report.status === 'open')
  const handled = reports.filter((report) => report.status !== 'open')
  const categories = Object.entries(
    open.reduce<Record<string, number>>((counts, report) => {
      const label = questionReportCategoryLabels[report.category]
      counts[label] = (counts[label] ?? 0) + 1
      return counts
    }, {}),
  )
  const otherRevision = open.find((report) => report.wordRevisionId !== viewedRevisionId)
  return (
    <section aria-labelledby="question-reports-title" className="mt-5 rounded-lg border">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
        <h3 id="question-reports-title" className="flex items-center gap-1.5 text-sm font-semibold">
          <MessageSquareWarning aria-hidden="true" className="size-4" />
          学员反馈
        </h3>
        <span className="text-sm text-muted-foreground">
          {open.length
            ? [`${open.length} 条待处理`, ...categories.map(([label, n]) => `${label} ${n}`)].join(
                ' · ',
              )
            : '没有待处理的反馈'}
        </span>
      </div>
      {otherRevision ? (
        <p className="mx-4 mb-3 flex flex-wrap items-center gap-2 rounded-md bg-muted px-3 py-2 text-sm">
          这些反馈针对 v{otherRevision.revisionNumber}，当前查看的是 v{viewedRevisionNumber}。
          <Link
            href={revisionHref(otherRevision.wordRevisionId)}
            className="rounded-sm text-accent-strong underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
          >
            查看 v{otherRevision.revisionNumber}
          </Link>
        </p>
      ) : null}
      {open.map((report) => (
        <div
          key={report.reportId}
          className="flex flex-col gap-3 border-t px-4 py-3 sm:flex-row sm:items-start sm:justify-between"
        >
          <ReportBody report={report} />
          {canDispose ? (
            <div className="flex shrink-0 gap-2">
              <DisposeButton report={report} wordId={wordId} result="confirmed" />
              <DisposeButton report={report} wordId={wordId} result="dismissed" />
            </div>
          ) : null}
        </div>
      ))}
      {handled.length ? (
        <details className="border-t px-4 py-3">
          <summary className="w-fit cursor-pointer text-sm text-muted-foreground">
            已处理 {handled.length} 条
          </summary>
          {handled.map((report) => (
            <div key={report.reportId} className="flex flex-col gap-2 border-t py-3 last:pb-0">
              <ReportBody report={report} />
              <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
                <Badge variant="status">
                  <BadgeDot tone={report.status === 'confirmed' ? 'success' : 'neutral'} />
                  <BadgeLabel>{report.status === 'confirmed' ? '属实' : '无效'}</BadgeLabel>
                </Badge>
                {[
                  report.disposedByName,
                  report.disposedAt ? formatDateTime(report.disposedAt) : null,
                  report.dispositionNote,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
          ))}
        </details>
      ) : null}
    </section>
  )
}
