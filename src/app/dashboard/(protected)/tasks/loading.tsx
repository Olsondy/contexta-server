import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

const groups = ['recent-tasks', 'earlier-tasks']
const rows = ['task-1', 'task-2', 'task-3', 'task-4']
const columns = ['scheme', 'purpose', 'progress', 'activity', 'submitted', 'actions']

export default function TasksLoading() {
  return (
    <div className="flex min-w-0 flex-col gap-4" role="status" aria-label="正在加载任务中心">
      <div className="flex gap-4" aria-hidden="true">
        <Skeleton className="h-8 w-20" />
        <Skeleton className="h-8 w-20" />
      </div>
      <div className="flex flex-wrap items-end justify-between gap-3" aria-hidden="true">
        <div className="flex min-w-0 flex-wrap items-end gap-3">
          <div className="flex max-w-full flex-col gap-2">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-8 w-64 max-w-full" />
          </div>
          <div className="flex max-w-full flex-col gap-2">
            <Skeleton className="h-4 w-16" />
            <Skeleton className="h-8 w-48 max-w-full" />
          </div>
        </div>
        <div className="flex gap-2">
          <Skeleton className="h-7 w-24" />
          <Skeleton className="h-7 w-28" />
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-4" aria-hidden="true">
        {groups.map((group) => (
          <div key={group} className="flex min-w-0 flex-col gap-2">
            <div className="flex items-center gap-2">
              <Skeleton className="size-4" />
              <Skeleton className="h-5 w-32" />
              <Skeleton className="h-4 w-24" />
            </div>
            <div className="min-w-0 rounded-lg border bg-card">
              <Table className="min-w-5xl table-fixed">
                <colgroup>
                  <col className="w-1/4" />
                  <col className="w-1/10" />
                  <col className="w-1/4" />
                  <col className="w-3/20" />
                  <col className="w-3/20" />
                  <col />
                </colgroup>
                <TableHeader>
                  <TableRow>
                    {columns.map((column) => (
                      <TableHead key={column}>
                        <Skeleton className="h-4 w-14" />
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => (
                    <TableRow key={row}>
                      <TableCell>
                        <div className="flex items-start gap-2 py-1">
                          <Skeleton className="mt-0.5 size-4 shrink-0" />
                          <div className="flex min-w-0 flex-1 flex-col gap-2">
                            <Skeleton className="h-5 w-4/5" />
                            <Skeleton className="h-3 w-2/3" />
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <Skeleton className="h-4 w-16" />
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col gap-2">
                          <Skeleton className="h-3 w-2/3" />
                          <Skeleton className="h-1.5 w-full" />
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col gap-2">
                          <Skeleton className="h-4 w-4/5" />
                          <Skeleton className="h-3 w-12" />
                        </div>
                      </TableCell>
                      <TableCell>
                        <Skeleton className="h-4 w-16" />
                      </TableCell>
                      <TableCell>
                        <Skeleton className="mx-auto h-7 w-14" />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        ))}
      </div>
      <div className="flex items-center justify-between gap-3" aria-hidden="true">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-8 w-48" />
      </div>
    </div>
  )
}
