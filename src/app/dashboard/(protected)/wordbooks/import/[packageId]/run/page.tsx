import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ExportBackLink } from '@/components/content-transfer/export-display'
import { ExportPolling } from '@/components/content-transfer/export-polling'
import { ResumeImport } from '@/components/content-transfer/import-selection'
import { RecheckImport } from '@/components/content-transfer/import-upload'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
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
import { requireContentImportActor } from '@/modules/content-transfer/admin-entry'
import { packageNameFromFilename } from '@/modules/content-transfer/contracts'
import { importHistoryPath } from '@/modules/content-transfer/import-contracts'
import type { ImportCounts } from '@/modules/content-transfer/import-run-contracts'
import { readLatestContentImport } from '@/modules/content-transfer/import-run-service'
import { readContentImport } from '@/modules/content-transfer/import-service'
import { audioChangeText, conflictText } from '@/modules/content-transfer/preview-words'

export const metadata: Metadata = { title: '导入结果' }

const compared = [
  ['review', '进入审核'],
  ['added', '新增内容'],
  ['updated', '更新内容'],
  ['skipped', '跳过内容'],
  ['replaced', '替换音频'],
  ['filled', '新增音频'],
  ['members', '加入词本'],
] as const satisfies ReadonlyArray<readonly [keyof ImportCounts, string]>

export default async function ContentImportRunPage({
  params,
}: {
  params: Promise<{ packageId: string }>
}) {
  const actor = await requireContentImportActor()
  const { packageId } = await params
  const run = await readLatestContentImport(packageId, actor)
  const record = await readContentImport(packageId, actor)
  if (!run || !record) notFound()
  const active = run.status === 'pending' || run.status === 'running'
  const completed = run.data.books.filter(({ actual }) => actual).length
  const current = run.data.books.find(({ code }) => code === run.data.currentBook)
  const uploadAgain = record.status === 'expired' || run.data.needsUpload
  const title = active
    ? '导入进行中'
    : run.status === 'succeeded'
      ? '导入完成'
      : completed
        ? '部分完成'
        : run.status === 'interrupted'
          ? '导入已中断'
          : '导入未完成'
  const packageName = packageNameFromFilename(record.filename)
  return (
    <div data-slot="admin-page" className="flex min-w-0 flex-col gap-4">
      <ExportBackLink href={importHistoryPath}>返回内容导入</ExportBackLink>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <Heading as="h1" title={title} />
          {packageName && (
            <p className="mt-1 text-sm text-muted-foreground wrap-anywhere">{packageName}</p>
          )}
        </div>
        {uploadAgain && (
          <Button render={<Link href={`${importHistoryPath}/new`} />}>重新上传</Button>
        )}
        {run.status === 'succeeded' &&
          run.hasRemaining &&
          (record.status !== 'imported' ? (
            <Button variant="outline" render={<Link href={`${importHistoryPath}/${packageId}`} />}>
              查看内容包
            </Button>
          ) : (
            record.expiresAt > new Date() && (
              <RecheckImport
                id={packageId}
                label="导入其余词本"
                returnHref={`${importHistoryPath}/${packageId}`}
              />
            )
          ))}
        {!active &&
          run.status !== 'succeeded' &&
          !uploadAgain &&
          (record.status !== 'partial' ? (
            <Button variant="outline" render={<Link href={`${importHistoryPath}/${packageId}`} />}>
              查看内容包
            </Button>
          ) : run.data.needsPreview ? (
            <RecheckImport
              id={packageId}
              label="重新对比"
              returnHref={`${importHistoryPath}/${packageId}`}
            />
          ) : (
            <ResumeImport packageId={packageId} />
          ))}
      </div>
      <ExportPolling active={active} />
      {active && (
        <Card>
          <CardContent className="space-y-2">
            <Progress tone="accent" value={run.progress}>
              <ProgressLabel>
                {run.data.stage === 'write' && current
                  ? `${current.name} · 核对并写入内容与音频`
                  : '正在校验内容包'}
              </ProgressLabel>
              <ProgressValue />
            </Progress>
            <p className="text-sm text-muted-foreground">后台执行中，关闭页面不会中断。</p>
          </CardContent>
        </Card>
      )}
      {run.failureReason && (
        <p role="status" className="text-sm text-destructive">
          {run.failureReason}
        </p>
      )}
      {record.status === 'expired' && <p className="text-sm">内容包已过期，请重新上传。</p>}
      <Card>
        <CardHeader>
          <CardTitle>
            词本结果（{completed} / {run.data.books.length}）
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>词本</TableHead>
                <TableHead>结果</TableHead>
                <TableHead>写入</TableHead>
                <TableHead>与确认时的差异</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {run.data.books.map((book) => {
                const actual = book.actual
                const writing = active && book.code === run.data.currentBook
                const label = actual
                  ? '已完成'
                  : writing
                    ? '写入中'
                    : book.failure
                      ? '未写入'
                      : '待处理'
                const differences = actual
                  ? compared.flatMap(([key, title]) =>
                      actual[key] === book.expected[key]
                        ? []
                        : [`${title} ${book.expected[key]} → ${actual[key]}`],
                    )
                  : []
                return (
                  <TableRow key={book.code}>
                    <TableCell className="font-medium">{book.name}</TableCell>
                    <TableCell>
                      <Badge variant="status">
                        <BadgeDot
                          tone={
                            actual
                              ? 'success'
                              : writing
                                ? 'accent'
                                : book.failure
                                  ? 'destructive'
                                  : 'neutral'
                          }
                          active={writing}
                        />
                        <BadgeLabel>{label}</BadgeLabel>
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {actual
                        ? `${actual.review} 个版本进入审核 · 音频${audioChangeText(actual) || '不变'}`
                        : '—'}
                    </TableCell>
                    <TableCell className="max-w-sm whitespace-normal">
                      {book.failure ??
                        (actual
                          ? [
                              ...differences,
                              ...actual.conflicts.map((issue) => conflictText(issue)),
                            ].join(' · ') || '一致'
                          : '—')}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  )
}
