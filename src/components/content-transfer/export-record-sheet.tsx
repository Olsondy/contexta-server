'use client'

import { useRouter } from 'next/navigation'
import { ExportDownloadButton, ExportScale } from '@/components/content-transfer/export-display'
import { ExportPolling } from '@/components/content-transfer/export-polling'
import { ExportPushes } from '@/components/content-transfer/export-pushes'
import { SheetActions, SheetBody } from '@/components/sheet-layout'
import { Card, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { formatExactDateTime } from '@/lib/format'
import type { readContentExport } from '@/modules/content-transfer/service'

type RecordDetail = NonNullable<Awaited<ReturnType<typeof readContentExport>>>
const deliveryLabels = { running: '下载中', succeeded: '下载完成', failed: '下载失败' } as const

export function ExportRecordSheet({
  record,
  closeHref,
  targets,
  pushReady,
}: {
  record: RecordDetail
  closeHref: string
  targets: { id: string; name: string }[]
  pushReady: boolean
}) {
  const router = useRouter()
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) router.replace(closeHref, { scroll: false })
      }}
    >
      <SheetContent className="w-full max-w-xl">
        <SheetHeader>
          <SheetTitle>导出记录</SheetTitle>
          <SheetDescription className="wrap-anywhere font-mono">{record.filename}</SheetDescription>
        </SheetHeader>
        <SheetBody className="space-y-5">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">打包时间</dt>
            <dd>{formatExactDateTime(record.completedAt)}</dd>
            <dt className="text-muted-foreground">操作人</dt>
            <dd>{record.actorName}</dd>
            {record.summary && record.byteSize ? (
              <>
                <dt className="text-muted-foreground">规模</dt>
                <dd>
                  <ExportScale {...record.summary} byteSize={record.byteSize} />
                </dd>
              </>
            ) : null}
          </dl>
          <div className="space-y-1 text-sm">
            <h3 className="font-medium">词本（{record.wordbooks.length}）</h3>
            <p>{record.wordbooks.map((book) => book.name).join('、')}</p>
          </div>
          <ExportPushes
            id={record.id}
            pushes={record.pushes}
            targets={targets}
            enabled={pushReady}
          />
          <Card size="sm">
            <CardHeader className="border-b">
              <CardTitle>下载记录（{record.deliveries.length}）</CardTitle>
            </CardHeader>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>送到哪里</TableHead>
                  <TableHead>结果</TableHead>
                  <TableHead>时间</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {record.deliveries.map((delivery) => (
                  <TableRow key={delivery.id}>
                    <TableCell>下载文件</TableCell>
                    <TableCell>{deliveryLabels[delivery.status]}</TableCell>
                    <TableCell className="tabular-nums text-muted-foreground">
                      {formatExactDateTime(delivery.createdAt)}
                    </TableCell>
                  </TableRow>
                ))}
                {!record.deliveries.length && (
                  <TableRow>
                    <TableCell colSpan={3}>还没有下载记录</TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </Card>
        </SheetBody>
        <SheetActions>
          <ExportDownloadButton
            id={record.id}
            label={record.deliveries.length ? '重新下载' : '下载文件'}
          />
        </SheetActions>
        <ExportPolling
          active={
            record.deliveries.some((item) => item.status === 'running') ||
            record.pushes.some((item) => item.status === 'pending' || item.status === 'running')
          }
        />
      </SheetContent>
    </Sheet>
  )
}
