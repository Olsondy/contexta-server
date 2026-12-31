import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { ExportBackLink } from '@/components/content-transfer/export-display'
import { ExportPolling } from '@/components/content-transfer/export-polling'
import { ImportStatus } from '@/components/content-transfer/import-display'
import { ImportPreview } from '@/components/content-transfer/import-preview'
import {
  CopyImportIssue,
  ImportUpload,
  RecheckImport,
} from '@/components/content-transfer/import-upload'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Heading } from '@/components/ui/heading'
import { Progress, ProgressLabel, ProgressValue } from '@/components/ui/progress'
import { formatDateTime } from '@/lib/format'
import { requireContentImportActor } from '@/modules/content-transfer/admin-entry'
import { formatExportSize, packageNameFromFilename } from '@/modules/content-transfer/contracts'
import { importHistoryPath } from '@/modules/content-transfer/import-contracts'
import { importRunPath } from '@/modules/content-transfer/import-run-contracts'
import { readLatestContentImport } from '@/modules/content-transfer/import-run-service'
import { readContentImport, readImportPreview } from '@/modules/content-transfer/import-service'

export const metadata: Metadata = { title: '导入详情' }

export default async function ContentImportPage({
  params,
  searchParams,
}: {
  params: Promise<{ packageId: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const actor = await requireContentImportActor()
  const { packageId } = await params
  const query = await searchParams
  const stringParam = (key: string) =>
    typeof query[key] === 'string' ? query[key].slice(0, 120) : undefined
  const record = await readContentImport(packageId, actor)
  if (!record) notFound()
  const { status } = record
  if (status === 'imported' || status === 'importing' || status === 'partial')
    redirect(importRunPath(packageId))
  const lastRun = status === 'ready' ? await readLatestContentImport(packageId, actor) : null
  const preview =
    status === 'ready' ? await readImportPreview(packageId, stringParam('book'), actor) : null
  const title =
    status === 'ready' ? '导入预览' : status === 'failed' ? '内容包检查未通过' : '导入内容包'
  const page = Number(stringParam('page'))
  return (
    <div data-slot="admin-page" className="flex min-w-0 flex-col gap-4">
      <ExportBackLink href={importHistoryPath}>返回内容导入</ExportBackLink>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Heading as="h1" title={title} />
          <ImportStatus status={status} />
        </div>
        <div className="flex flex-wrap gap-2">
          {status === 'failed' && record.failureReason && (
            <CopyImportIssue issue={record.failureReason} />
          )}
          {status === 'ready' && <RecheckImport id={packageId} label="重新对比" />}
          {(status === 'failed' || status === 'interrupted' || status === 'received') && (
            <RecheckImport id={packageId} label={status === 'received' ? '开始检查' : '重新检查'} />
          )}
          {(status === 'failed' || status === 'expired') && (
            <Button render={<Link href={`${importHistoryPath}/new`} />}>重新选择内容包</Button>
          )}
        </div>
      </div>
      <dl className="flex flex-wrap gap-x-6 gap-y-2 rounded-lg border p-4 text-sm">
        {[
          ['内容包', packageNameFromFilename(record.filename) ?? record.filename],
          ['来源', record.sourceEnvironment === 'local' ? '本地' : null],
          ['导出时间', record.exportedAt && formatDateTime(record.exportedAt)],
          ['接收方式', record.method === 'push' ? '服务器推送' : '手动上传'],
          ['密钥', record.pushKeyName],
          ['大小', formatExportSize(record.size)],
          ['接收时间', record.receivedAt && formatDateTime(record.receivedAt)],
          ['保留至', formatDateTime(record.expiresAt)],
        ].map(
          ([label, value]) =>
            value && (
              <div key={label} className="min-w-0">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="mt-1 wrap-anywhere">{value}</dd>
              </div>
            ),
        )}
      </dl>
      <ExportPolling
        active={status === 'checking' || (status === 'uploading' && record.method === 'push')}
      />
      {status === 'uploading' &&
        (record.method === 'push' ? (
          <p role="status" className="text-sm text-muted-foreground">
            正在接收内容包。中断后可在本地管理端继续推送。
          </p>
        ) : (
          <ImportUpload existing={{ id: packageId, filename: record.filename }} />
        ))}
      {status === 'checking' && (
        <Card>
          <CardContent>
            <Progress tone="accent" value={record.progress ?? 0}>
              <ProgressLabel>正在检查文件与内容完整性…</ProgressLabel>
              <ProgressValue />
            </Progress>
          </CardContent>
        </Card>
      )}
      {record.failureReason && (status === 'failed' || status === 'interrupted') && (
        <Card>
          <CardHeader>
            <CardTitle>检查问题</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="wrap-anywhere text-sm">{record.failureReason}</p>
          </CardContent>
        </Card>
      )}
      {preview && (
        <ImportPreview
          id={packageId}
          preview={preview}
          rawTab={stringParam('tab')}
          query={stringParam('q') ?? ''}
          wordId={stringParam('word')}
          page={Number.isSafeInteger(page) && page > 0 ? page : 1}
          completed={
            lastRun?.data.books.filter((book) => book.actual).map(({ code }) => code) ?? []
          }
        />
      )}
    </div>
  )
}
