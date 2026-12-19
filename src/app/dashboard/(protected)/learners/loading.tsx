import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

const rows = ['learner-1', 'learner-2', 'learner-3', 'learner-4', 'learner-5']
const columns = ['学员', '状态', '登录渠道', '手机号', '活动会话', '注册时间', '最近认证', '操作']

export default function LearnersLoading() {
  return (
    <div className="flex min-w-0 flex-col gap-4" role="status" aria-label="正在加载学员">
      <div className="flex flex-wrap gap-2">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-8 w-36" />
        <Skeleton className="h-8 w-80" />
      </div>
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
                    <Skeleton className={column === '操作' ? 'ml-auto h-7 w-24' : 'h-5 w-20'} />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
