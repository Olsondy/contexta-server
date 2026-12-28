'use client'

import { X } from 'lucide-react'
import Link from 'next/link'
import type { TaskActionState } from '@/app/dashboard/(protected)/tasks/actions'
import { Alert, AlertDescription, AlertStatus, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  type TaskCenterQuery,
  taskCenterHref,
} from '@/modules/content/generation/task-center-presentation'

export type TaskOperationResult = {
  state: TaskActionState
  batchId: string
  batchName: string
  names: Record<string, string>
  dismissed?: boolean
}

/** Submission feedback stays compact; execution details belong to the table. */
export function TaskOperationFeedback({
  result,
  query,
  onDismiss,
}: {
  result: TaskOperationResult
  query: TaskCenterQuery
  onDismiss: () => void
}) {
  const { state } = result
  const failures = state.items?.filter((item) => item.error) ?? []
  const submitted = state.items?.filter((item) => item.runId).length ?? 0
  const hasErrors = Boolean(state.error || failures.length)
  const status = hasErrors
    ? submitted > 0
      ? { label: '部分提交', tone: 'warning' as const }
      : { label: '错误', tone: 'destructive' as const }
    : submitted > 0
      ? { label: '已提交', tone: 'success' as const }
      : {
          label: state.items ? '未提交' : '已完成',
          tone: 'neutral' as const,
        }
  return (
    <Alert
      role={hasErrors ? 'alert' : 'status'}
      className="animate-in fade-in-0 slide-in-from-top-4 duration-(--duration-reveal) ease-(--ease-out) gap-x-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
    >
      <AlertTitle className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pr-8 font-normal">
        <AlertStatus tone={status.tone}>{status.label}</AlertStatus>
        <span className="min-w-0 text-muted-foreground wrap-anywhere">
          {query.batch !== result.batchId ? `${result.batchName} · ` : ''}
          {state.items
            ? submitted
              ? `${hasErrors ? '已提交 ' : ''}${submitted} 项生成${failures.length ? `，${failures.length} 项未提交` : ''}`
              : '本次生成未提交'
            : (state.error ?? state.success)}
        </span>
      </AlertTitle>
      <AlertDescription className="sr-only">
        {state.items && query.batch !== result.batchId ? `${result.batchName} · ` : ''}
        {state.items
          ? submitted
            ? '可在重试记录中查看执行进度。'
            : (state.error ?? '请查看未提交原因后重新操作。')
          : result.batchName}
      </AlertDescription>
      {submitted > 0 && (
        <div className="mt-2 pr-8 sm:col-start-2 sm:row-start-1 sm:mt-0">
          <Button
            variant="outline"
            render={
              <Link
                prefetch={false}
                scroll={false}
                href={taskCenterHref(query, {
                  batch: result.batchId,
                  view: 'retries',
                  retryScope: 'latest',
                  runStatus: 'all',
                  runGrade: 'all',
                  q: '',
                  runPage: 1,
                })}
              />
            }
          >
            查看重试记录
          </Button>
        </div>
      )}
      {failures.length > 0 && (
        <details open className="mt-2 min-w-0 sm:col-span-2">
          <summary className="w-fit cursor-pointer text-sm">未提交项（{failures.length}）</summary>
          <ul className="mt-2 max-h-40 overflow-y-auto text-sm">
            {failures.map((item) => (
              <li key={item.sourceRunId} className="flex flex-wrap gap-x-3 gap-y-1 border-t py-2">
                <strong className="font-medium wrap-anywhere">
                  {result.names[item.sourceRunId] ?? item.sourceRunId}
                </strong>
                <span className="text-muted-foreground wrap-anywhere">{item.error}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="absolute top-1 right-1"
        aria-label="关闭操作结果提示"
        onClick={onDismiss}
      >
        <X aria-hidden="true" />
      </Button>
    </Alert>
  )
}
