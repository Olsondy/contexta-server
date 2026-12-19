import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

const rows = ['log-1', 'log-2', 'log-3', 'log-4', 'log-5', 'log-6']
const columns = ['时间', '操作人', '动作', '对象', '操作']

export default function AuditLogLoading() {
  return (
    <div className="flex min-w-0 flex-col gap-4" role="status" aria-label="正在加载审计日志">
      <div className="flex flex-wrap items-end gap-3">
        <Skeleton className="h-14 w-full sm:w-44" />
        <Skeleton className="h-14 w-full sm:w-44" />
        <Skeleton className="h-14 w-full sm:w-76" />
        <Skeleton className="h-14 min-w-64 flex-1" />
      </div>
      <Skeleton className="h-8 w-28" />
      <div className="rounded-lg border bg-card">
        <Table aria-hidden="true">
          <TableHeader>
            <TableRow>
              {columns.map((column) => (
                <TableHead key={column} className={column === '操作' ? 'text-right' : undefined}>
                  {column}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row}>
                {columns.map((column) => (
                  <TableCell key={column} className={column === '操作' ? 'text-right' : undefined}>
                    <Skeleton className={column === '操作' ? 'ml-auto h-7 w-20' : 'h-5 w-24'} />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <Skeleton className="h-8 w-40 self-end" />
    </div>
  )
}
