import Link from 'next/link'
import type { ReactNode } from 'react'
import { AuditLogLink } from '@/components/audit-log-link'
import { RevisionStatusBadge, TaskStatusBadge } from '@/components/status-badges'
import { Button } from '@/components/ui/button'
import { formatExactDateTime } from '@/lib/format'
import { taskRunError, taskRunLabels } from '@/modules/content/generation/task-center-presentation'
import type {
  GenerationTaskBatchDto,
  GenerationTaskRunDto,
} from '@/modules/content/generation/task-center-service'

type ExecutionModel = GenerationTaskRunDto['model'] | GenerationTaskBatchDto['model']

/** Read one attempt without losing the list or its current selection. */
export function TaskExecutionRecord({
  run,
  history,
  schemeModel,
  modelName,
  canViewTechnicalDetails,
  canReadAudit,
  onSelect,
  children,
}: {
  run: GenerationTaskRunDto
  history: GenerationTaskRunDto[]
  schemeModel: ExecutionModel
  modelName: (model: ExecutionModel) => string
  canViewTechnicalDetails: boolean
  canReadAudit?: boolean
  onSelect: (runId: string) => void
  children?: ReactNode
}) {
  const reasons = [...new Set(run.failureReasons.length ? run.failureReasons : [taskRunError(run)])]
  return (
    <div className="space-y-6" data-slot="task-execution-record">
      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 lang="en" className="ctxa-type-word text-xl font-semibold wrap-anywhere">
            {run.lemma}
          </h4>
          <TaskStatusBadge status={run.status} label={taskRunLabels[run.status]} />
        </div>
        <p className="text-sm text-muted-foreground">{run.purposeName}</p>
        {run.revision && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Link
              className="text-accent-strong underline underline-offset-4"
              href={`/dashboard/words/${run.wordId}?revision=${run.revision.id}#generated-content`}
            >
              内容版本 v{run.revision.number}
            </Link>
            <RevisionStatusBadge status={run.revision.status} />
          </div>
        )}
      </section>
      {run.status === 'failed' && (
        <section className="space-y-3">
          <h4 className="text-sm font-medium">异常原因（{reasons.length}）</h4>
          <ol className="list-decimal space-y-3 pl-5 text-sm leading-relaxed marker:text-destructive">
            {reasons.map((reason) => (
              <li key={reason} className="pl-1 wrap-anywhere">
                {reason}
              </li>
            ))}
          </ol>
        </section>
      )}
      {run.status === 'cancelled' && (
        <p className="text-sm text-muted-foreground">{taskRunError(run)}</p>
      )}
      <section className="space-y-3">
        <h4 className="text-sm font-medium">本次执行</h4>
        <dl className="space-y-3 text-sm">
          {canViewTechnicalDetails && (
            <>
              <div>
                <dt className="text-muted-foreground">执行模型</dt>
                <dd className="wrap-anywhere">{modelName(run.model)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">原定模型</dt>
                <dd className="wrap-anywhere">{modelName(schemeModel)}</dd>
              </div>
            </>
          )}
          {(
            [
              ['提交时间', run.createdAt],
              ['开始执行', run.startedAt],
              ['结束执行', run.completedAt],
            ] as const
          ).map(([label, time]) => (
            <div key={label}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="tabular-nums">{formatExactDateTime(time)}</dd>
            </div>
          ))}
          {run.operatorNote && (
            <div>
              <dt className="text-muted-foreground">补充说明</dt>
              <dd className="wrap-anywhere">{run.operatorNote}</dd>
            </div>
          )}
        </dl>
        {canReadAudit && <AuditLogLink id={run.runId} />}
      </section>
      <section className="space-y-3">
        <h4 className="text-sm font-medium">执行历史（{history.length}）</h4>
        <ol className="divide-y">
          {history.map((attempt, index) => (
            <li key={attempt.runId} className="py-2 first:pt-0">
              <Button
                variant="ghost"
                className="h-auto w-full justify-start py-2 text-left font-normal whitespace-normal aria-pressed:bg-accent-muted aria-pressed:text-accent-muted-foreground"
                aria-pressed={attempt.runId === run.runId}
                aria-label={`查看 ${attempt.lemma} ${attempt.retryOfRunId ? `第 ${history.length - index} 次尝试` : '首次生成'}`}
                onClick={() => onSelect(attempt.runId)}
              >
                <span className="min-w-0 flex-1 space-y-1">
                  <span className="flex flex-wrap justify-between gap-2">
                    <span>
                      {attempt.retryOfRunId ? `第 ${history.length - index} 次尝试` : '首次生成'}
                    </span>
                    <TaskStatusBadge
                      status={attempt.status}
                      label={taskRunLabels[attempt.status]}
                    />
                  </span>
                  <span className="block text-xs tabular-nums">
                    {formatExactDateTime(attempt.createdAt)}
                  </span>
                  {canViewTechnicalDetails && (
                    <span className="block text-xs wrap-anywhere">{modelName(attempt.model)}</span>
                  )}
                </span>
              </Button>
            </li>
          ))}
        </ol>
      </section>
      {children}
    </div>
  )
}
