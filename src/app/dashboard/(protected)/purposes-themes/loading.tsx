import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

const skeletonRowKeys = ['sk-1', 'sk-2', 'sk-3', 'sk-4', 'sk-5', 'sk-6']

/** Matches the default 学习用途 tab: tabs, toolbar and its five-column table. */
export default function PurposesThemesLoading() {
  return (
    <div className="flex flex-col gap-4" role="status" aria-label="正在加载用途主题">
      <div className="flex gap-4 border-b pb-2">
        <Skeleton className="h-6 w-16" />
        <Skeleton className="h-6 w-16" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Skeleton className="h-8 w-60" />
        <Skeleton className="h-8 w-32" />
      </div>
      <div className="overflow-x-auto rounded-lg border bg-card">
        <Table aria-hidden="true">
          <TableHeader>
            <TableRow>
              <TableHead>学习用途</TableHead>
              <TableHead>内容主题</TableHead>
              <TableHead>词本</TableHead>
              <TableHead>创建时间</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {skeletonRowKeys.map((rowKey) => (
              <TableRow key={rowKey}>
                <TableCell>
                  <Skeleton className="h-5 w-28" />
                </TableCell>
                <TableCell>
                  <Skeleton className="h-5 w-12" />
                </TableCell>
                <TableCell>
                  <Skeleton className="h-5 w-12" />
                </TableCell>
                <TableCell>
                  <Skeleton className="h-4 w-28" />
                </TableCell>
                <TableCell>
                  <div className="flex justify-end gap-2">
                    <Skeleton className="h-7 w-14" />
                    <Skeleton className="h-7 w-14" />
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
