import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

const rows = ['member-1', 'member-2', 'member-3', 'member-4', 'member-5']
const columns = ['单词', '内容状态', '发布', '音频', '更新时间', '操作']

export default function WordbookDetailLoading() {
  return (
    <div className="flex min-w-0 flex-col gap-4" role="status" aria-label="正在加载词本详情">
      <Skeleton className="h-7 w-24" />
      <div className="flex min-w-0 flex-col border-b pb-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="grid min-w-0 gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <Skeleton className="h-8 w-48 max-w-full" />
              <Skeleton className="h-6 w-20 rounded-full" />
            </div>
            <div className="flex flex-wrap gap-x-6 gap-y-1.5">
              <Skeleton className="h-5 w-52" />
              <Skeleton className="h-5 w-24" />
            </div>
            <Skeleton className="h-5 w-96 max-w-full" />
            <Skeleton className="mt-1 h-5 w-64 max-w-full" />
          </div>
          <div className="flex gap-2">
            <Skeleton className="h-8 w-24" />
            <Skeleton className="h-8 w-28" />
            <Skeleton className="size-8" />
          </div>
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Skeleton className="h-8 w-80 max-w-full" />
          <div className="ml-auto flex w-full flex-wrap justify-end gap-3 md:w-auto">
            <Skeleton className="h-8 w-24" />
            <Skeleton className="h-8 w-16" />
            <Skeleton className="h-8 w-24" />
            <Skeleton className="h-8 w-56 max-w-full" />
          </div>
        </div>
        <div className="overflow-x-auto rounded-lg border bg-card">
          <Table aria-hidden="true">
            <TableHeader>
              <TableRow>
                {columns.map((column) => (
                  <TableHead key={column}>{column}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row}>
                  {columns.map((column) => (
                    <TableCell key={column}>
                      <Skeleton className="h-5 w-20" />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <div className="flex justify-between gap-3">
          <Skeleton className="h-5 w-24" />
          <Skeleton className="h-8 w-36" />
        </div>
      </div>
    </div>
  )
}
