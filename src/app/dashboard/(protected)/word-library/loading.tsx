import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

const rows = ['word-1', 'word-2', 'word-3', 'word-4', 'word-5', 'word-6']

export default function WordRegistryLoading() {
  return (
    <div className="flex min-w-0 flex-col gap-4" role="status" aria-label="正在加载词条">
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-5" aria-hidden="true">
        <div className="grid w-full min-w-0 grid-cols-1 items-end gap-3 md:flex md:w-auto md:flex-wrap">
          <div className="grid w-full min-w-0 gap-2 md:w-60">
            <Skeleton className="h-5 w-8" />
            <Skeleton className="h-11 w-full md:h-8 pointer-coarse:h-11" />
          </div>
          <div className="grid w-full min-w-0 gap-2 md:w-32">
            <Skeleton className="h-5 w-16" />
            <Skeleton className="h-11 w-full md:h-8 pointer-coarse:h-11" />
          </div>
        </div>
        <div className="ml-auto flex min-h-11 items-center gap-2 md:min-h-8 pointer-coarse:min-h-11">
          <Skeleton className="h-11 w-24 md:h-8 pointer-coarse:h-11" />
        </div>
      </div>
      <div className="pointer-events-none overflow-x-auto rounded-lg border bg-card">
        <Table aria-hidden="true">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-10 px-3">
                <Skeleton className="size-4" />
              </TableHead>
              <TableHead className="w-[18%]">单词</TableHead>
              <TableHead className="w-[30%]">学习优先级</TableHead>
              <TableHead>登记方式</TableHead>
              <TableHead className="hidden md:table-cell">登记人</TableHead>
              <TableHead className="hidden md:table-cell">登记时间</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row} className="hover:bg-transparent">
                <TableCell className="px-3">
                  <Skeleton className="size-4" />
                </TableCell>
                <TableCell>
                  <Skeleton className="h-5 w-28 max-w-full" />
                </TableCell>
                <TableCell>
                  <Skeleton className="h-6 w-40 max-w-full" />
                </TableCell>
                <TableCell>
                  <Skeleton className="h-5 w-20" />
                </TableCell>
                <TableCell className="hidden md:table-cell">
                  <Skeleton className="h-5 w-20" />
                </TableCell>
                <TableCell className="hidden md:table-cell">
                  <Skeleton className="h-5 w-32" />
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex items-center justify-end gap-2">
                    <Skeleton className="h-7 w-14" />
                    <Skeleton className="h-7 w-14" />
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-4 py-2" aria-hidden="true">
        <Skeleton className="h-5 w-52" />
        <div className="flex items-center gap-1">
          <Skeleton className="h-7 w-20" />
          <Skeleton className="size-7" />
          <Skeleton className="h-7 w-20" />
        </div>
      </div>
      <span className="sr-only">正在加载词条</span>
    </div>
  )
}
