import type { MouseEvent } from 'react'
import { Skeleton } from '@/components/ui/skeleton'

/** Opens a task's drawer; the event lets the page open it before the server has answered. */
export type OpenDetails = (trigger: HTMLAnchorElement, event: MouseEvent<HTMLAnchorElement>) => void

/** Placeholder for a drawer that opened before its records arrived: tabs, list and record. */
export function TaskDetailsLoading({ panes = 2 }: { panes?: 1 | 2 }) {
  return (
    <div
      role="status"
      aria-label="正在加载执行明细"
      className="flex min-h-0 flex-1 flex-col gap-4 p-4"
    >
      <div className="flex gap-4">
        <Skeleton className="h-6 w-20" />
        <Skeleton className="h-6 w-20" />
        <Skeleton className="h-6 w-20" />
      </div>
      <div
        className={panes === 2 ? 'grid min-h-0 flex-1 gap-4 md:grid-cols-2' : 'grid min-h-0 flex-1'}
      >
        {Array.from({ length: panes }, (_, pane) => `pane-${pane}`).map((pane) => (
          <div
            key={pane}
            className="flex min-h-0 flex-col gap-4 overflow-hidden rounded-lg border bg-card p-4"
          >
            {Array.from({ length: 9 }, (_, row) => `row-${row}`).map((row) => (
              <Skeleton key={row} className="h-7 w-full shrink-0" />
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
