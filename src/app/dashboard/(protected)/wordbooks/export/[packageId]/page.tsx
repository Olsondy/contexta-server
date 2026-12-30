import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { cancelContentExportAction } from '@/app/dashboard/actions/content-transfer'
import {
  ExportBackLink,
  ExportDownloadButton,
  ExportScale,
  ExportStatus,
} from '@/components/content-transfer/export-display'
import { AutoDownloadExport, ExportPolling } from '@/components/content-transfer/export-polling'
import { ExportPushes } from '@/components/content-transfer/export-pushes'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Heading } from '@/components/ui/heading'
import { Progress, ProgressLabel, ProgressValue } from '@/components/ui/progress'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { requireContentExportActor } from '@/modules/content-transfer/admin-entry'
import { exportHistoryPath, newExportHref } from '@/modules/content-transfer/contracts'
import { readPushSettings } from '@/modules/content-transfer/push-settings'
import { readContentExport } from '@/modules/content-transfer/service'

export const metadata: Metadata = { title: '导出内容包' }

export default async function ContentExportProgressPage({
  params,
  searchParams,
}: {
  params: Promise<{ packageId: string }>
  searchParams: Promise<{ download?: string }>
}) {
  const actor = await requireContentExportActor()
  const { packageId } = await params
  const [record, settings, query] = await Promise.all([
    readContentExport(packageId, actor),
    readPushSettings(actor),
    searchParams,
  ])
  if (!record) notFound()
  const active = record.status === 'running' || record.status === 'pending'
  const ready = Boolean(record.status === 'succeeded' && record.summary && record.byteSize)
  const delivered = record.deliveries.some((item) => item.status === 'succeeded')
  const phase =
    record.progress < 20 ? '读取词条内容' : record.progress < 90 ? '整理音频' : '校验内容包'

  return (
    <div data-slot="admin-page" className="flex min-w-0 flex-col gap-4">
      <ExportBackLink href={exportHistoryPath}>返回内容导出</ExportBackLink>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Heading
            as="h1"
            title={
              record.pushes.length ? '导出并推送' : delivered ? '导出文件已下载' : '导出并下载文件'
            }
          />
          <ExportStatus status={record.status} download={record.deliveries[0]?.status} />
        </div>
        {active ? (
          <form action={cancelContentExportAction.bind(null, record.id)}>
            <Button type="submit" variant="destructive">
              取消
            </Button>
          </form>
        ) : ready ? (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              render={<Link href={`${exportHistoryPath}?record=${record.id}`} />}
            >
              查看导出记录
            </Button>
            <ExportDownloadButton id={record.id} label={delivered ? '重新下载' : '下载文件'} />
          </div>
        ) : (
          <Button
            render={<Link href={newExportHref(record.selection.wordbookIds, record.selection)} />}
          >
            重新开始
          </Button>
        )}
      </div>
      {active && (
        <Card>
          <CardContent className="flex flex-col gap-4">
            <Progress value={record.progress} tone="accent">
              <ProgressLabel>{phase}</ProgressLabel>
              <ProgressValue />
            </Progress>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>词本</TableHead>
                  <TableHead>状态</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {record.wordbooks.map((book) => (
                  <TableRow key={book.id}>
                    <TableCell>{book.name}</TableCell>
                    <TableCell>
                      <ExportStatus status={record.status} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
      {record.failureReason && (
        <Alert variant="destructive">
          <AlertDescription>{record.failureReason}</AlertDescription>
        </Alert>
      )}
      {ready && record.summary && record.byteSize ? (
        <Card>
          <CardContent>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
              <dt className="text-muted-foreground">文件名</dt>
              <dd className="wrap-anywhere font-mono">{record.filename}</dd>
              <dt className="text-muted-foreground">词本</dt>
              <dd>{record.wordbooks.map((book) => book.name).join('、')}</dd>
              <dt className="text-muted-foreground">规模</dt>
              <dd>
                <ExportScale {...record.summary} byteSize={record.byteSize} />
              </dd>
            </dl>
          </CardContent>
        </Card>
      ) : null}
      <ExportPushes
        id={record.id}
        pushes={record.pushes}
        targets={settings.targets}
        enabled={ready && settings.configured && Boolean(settings.sender)}
      />
      {ready && query.download === '1' ? <AutoDownloadExport id={record.id} /> : null}
      <ExportPolling
        active={
          active ||
          (ready && query.download === '1' && !delivered) ||
          record.pushes.some((push) => push.status === 'running' || push.status === 'pending') ||
          record.deliveries.some((delivery) => delivery.status === 'running')
        }
      />
    </div>
  )
}
