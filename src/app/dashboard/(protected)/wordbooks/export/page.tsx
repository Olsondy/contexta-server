import { Download, Search } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import {
  ExportBackLink,
  ExportStatus,
  exportStatusLabels,
} from '@/components/content-transfer/export-display'
import { ExportPolling, RefreshExports } from '@/components/content-transfer/export-polling'
import { ExportRecordSheet } from '@/components/content-transfer/export-record-sheet'
import { FilterChips, FilterForm } from '@/components/filter-form'
import { FilterSelect } from '@/components/filter-select'
import { PaginationBar } from '@/components/pagination-bar'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldLabel } from '@/components/ui/field'
import { Heading } from '@/components/ui/heading'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { formatDateTime } from '@/lib/format'
import { requireContentExportActor } from '@/modules/content-transfer/admin-entry'
import {
  exportBooksLabel,
  exportHistoryPath,
  exportRunStatuses,
  formatExportSize,
  newExportHref,
} from '@/modules/content-transfer/contracts'
import { exportPushSettingsPath } from '@/modules/content-transfer/push-contracts'
import { readPushSettings } from '@/modules/content-transfer/push-settings'
import { readContentExport, readContentExports } from '@/modules/content-transfer/service'

export const metadata: Metadata = { title: '内容导出' }

export default async function ContentExportHistoryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const actor = await requireContentExportActor()
  const params = await searchParams
  const query = typeof params.q === 'string' ? params.q.trim().slice(0, 120) : ''
  const status = exportRunStatuses.find((value) => value === params.status)
  const parsedPage = Number(params.page)
  const requestedPage =
    Number.isSafeInteger(parsedPage) && parsedPage >= 1 && parsedPage <= 100000 ? parsedPage : 1
  const [{ records, total, page, pageSize }, detail] = await Promise.all([
    readContentExports({ query, status, page: requestedPage }, actor),
    typeof params.record === 'string' ? readContentExport(params.record, actor) : null,
  ])

  const settings = detail ? await readPushSettings(actor) : null

  function href(targetPage = page, id?: string) {
    const search = new URLSearchParams()
    if (query) search.set('q', query)
    if (status) search.set('status', status)
    if (targetPage > 1) search.set('page', String(targetPage))
    if (id) search.set('record', id)
    return search.size ? `${exportHistoryPath}?${search}` : exportHistoryPath
  }

  return (
    <div data-slot="admin-page" className="flex min-w-0 flex-col gap-4">
      <ExportBackLink href="/dashboard/wordbooks">返回词本管理</ExportBackLink>
      <Heading as="h1" title="内容导出" />
      <h2 className="border-b pb-2 text-sm font-semibold">导出记录</h2>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <FilterForm aria-label="筛选导出记录" key={`${query}:${status}`}>
          <Field className="w-full md:w-56">
            <FieldLabel htmlFor="export-history-query">名称或词本</FieldLabel>
            <InputGroup>
              <InputGroupAddon align="inline-start">
                <Search aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                id="export-history-query"
                name="q"
                defaultValue={query}
                placeholder="搜索名称或词本，按回车查找"
              />
            </InputGroup>
          </Field>
          <FilterSelect
            name="status"
            value={status ?? ''}
            allLabel="全部结果"
            ariaLabel="结果"
            className="w-full md:w-40"
            options={exportRunStatuses.map((value) => ({
              value,
              label: exportStatusLabels[value],
            }))}
          />
        </FilterForm>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button variant="outline" render={<Link href={exportPushSettingsPath} />}>
            推送设置
          </Button>
          <RefreshExports />
          <Button render={<Link href={newExportHref()} />}>
            <Download aria-hidden="true" data-icon="inline-start" />
            新建导出
          </Button>
        </div>
      </div>
      <FilterChips
        resetHref={exportHistoryPath}
        searchParams={{ ...(query && { q: query }), ...(status && { status }) }}
        filters={[
          { name: 'q', value: query, label: `名称或词本：${query}` },
          {
            name: 'status',
            value: status ?? '',
            label: `结果：${status ? exportStatusLabels[status] : ''}`,
          },
        ]}
      />
      {records.length ? (
        <div className="rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>内容包</TableHead>
                <TableHead>送出目标</TableHead>
                <TableHead>最新结果</TableHead>
                <TableHead>操作人</TableHead>
                <TableHead>最近时间</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {records.map((record) => (
                <TableRow key={record.id}>
                  <TableCell>
                    <div className="font-medium">
                      {record.selection.name ??
                        exportBooksLabel(record.wordbooks.map((book) => book.name))}
                    </div>
                    <div className="text-xs text-muted-foreground tabular-nums">
                      {[
                        record.selection.name &&
                          exportBooksLabel(record.wordbooks.map((book) => book.name)),
                        record.summary && `${record.summary.wordCount} 词`,
                        record.byteSize && formatExportSize(record.byteSize),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </TableCell>
                  <TableCell>
                    {record.delivery ? (record.delivery.target ?? '下载文件') : '未送出'}
                  </TableCell>
                  <TableCell>
                    <ExportStatus status={record.status} delivery={record.delivery} />
                  </TableCell>
                  <TableCell>{record.actorName}</TableCell>
                  <TableCell>
                    {formatDateTime(
                      record.delivery?.createdAt ?? record.completedAt ?? record.createdAt,
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="outline"
                      size="sm"
                      render={
                        <Link
                          scroll={false}
                          href={
                            record.status === 'succeeded'
                              ? href(page, record.id)
                              : `${exportHistoryPath}/${record.id}`
                          }
                        />
                      }
                    >
                      {record.status === 'running' || record.status === 'pending'
                        ? '查看进度'
                        : '查看详情'}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <Empty className="min-h-64 border">
          <EmptyHeader>
            <EmptyTitle>{query || status ? '没有符合条件的记录' : '还没有导出记录'}</EmptyTitle>
            <EmptyDescription>
              {query || status ? '调整或清除筛选条件后重试。' : '点击「新建导出」打包词本内容。'}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {records.length > 0 && (
        <PaginationBar
          page={page}
          pageSize={pageSize}
          total={total}
          hrefForPage={href}
          label="导出记录分页"
        />
      )}
      {detail?.status === 'succeeded' && settings && (
        <ExportRecordSheet
          record={detail}
          closeHref={href()}
          targets={settings.targets}
          pushReady={settings.configured && Boolean(settings.sender)}
        />
      )}
      <ExportPolling
        active={records.some(
          (record) =>
            record.status === 'running' ||
            record.status === 'pending' ||
            record.delivery?.status === 'running',
        )}
      />
    </div>
  )
}
