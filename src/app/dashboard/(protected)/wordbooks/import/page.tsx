import { Search, Upload } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { ExportBackLink } from '@/components/content-transfer/export-display'
import { ExportPolling, RefreshExports } from '@/components/content-transfer/export-polling'
import { ImportStatus } from '@/components/content-transfer/import-display'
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
import { requireContentImportActor } from '@/modules/content-transfer/admin-entry'
import { formatExportSize, packageNameFromFilename } from '@/modules/content-transfer/contracts'
import {
  importHistoryPath,
  type UploadStatus,
  uploadStatusLabels,
} from '@/modules/content-transfer/import-contracts'
import { readContentImports } from '@/modules/content-transfer/import-service'
import { importPushSettingsPath } from '@/modules/content-transfer/push-contracts'

export const metadata: Metadata = { title: '内容导入' }

const statuses = Object.keys(uploadStatusLabels) as UploadStatus[]

export default async function ContentImportHistoryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const actor = await requireContentImportActor()
  const params = await searchParams
  const query = typeof params.q === 'string' ? params.q.trim().slice(0, 120) : ''
  const status = statuses.find((value) => value === params.status)
  const number = Number(params.page)
  const requestedPage = Number.isSafeInteger(number) && number > 0 && number <= 100000 ? number : 1
  const { records, total, page, pageSize } = await readContentImports(actor, {
    query,
    status,
    page: requestedPage,
  })
  function href(target: number) {
    const search = new URLSearchParams()
    if (query) search.set('q', query)
    if (status) search.set('status', status)
    if (target > 1) search.set('page', String(target))
    return search.size ? `${importHistoryPath}?${search}` : importHistoryPath
  }
  return (
    <div data-slot="admin-page" className="flex min-w-0 flex-col gap-4">
      <ExportBackLink href="/dashboard/wordbooks">返回词本管理</ExportBackLink>
      <Heading as="h1" title="内容导入" />
      <h2 className="border-b pb-2 text-sm font-semibold">导入记录</h2>
      <ExportPolling
        active={records.some(
          (record) =>
            record.status === 'checking' ||
            record.status === 'importing' ||
            (record.method === 'push' && record.status === 'uploading'),
        )}
      />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <FilterForm aria-label="筛选导入记录" key={href(page)}>
          <Field className="w-full md:w-64">
            <FieldLabel htmlFor="import-query">名称、词本或操作人</FieldLabel>
            <InputGroup>
              <InputGroupAddon align="inline-start">
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                id="import-query"
                name="q"
                defaultValue={query}
                placeholder="按回车查找"
              />
            </InputGroup>
          </Field>
          <FilterSelect
            name="status"
            value={status ?? ''}
            allLabel="全部结果"
            ariaLabel="结果"
            options={statuses.map((value) => ({ value, label: uploadStatusLabels[value] }))}
          />
        </FilterForm>
        <div className="flex gap-2">
          <Button variant="outline" render={<Link href={importPushSettingsPath} />}>
            接收密钥
          </Button>
          <RefreshExports />
          <Button render={<Link href={`${importHistoryPath}/new`} />}>
            <Upload aria-hidden="true" data-icon="inline-start" />
            导入内容包
          </Button>
        </div>
      </div>
      <FilterChips
        resetHref={importHistoryPath}
        searchParams={{ ...(query && { q: query }), ...(status && { status }) }}
        filters={[
          { name: 'q', value: query, label: `名称、词本或操作人：${query}` },
          {
            name: 'status',
            value: status ?? '',
            label: `结果：${status ? uploadStatusLabels[status] : ''}`,
          },
        ]}
      />
      {records.length ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>来源与方式</TableHead>
              <TableHead>内容包</TableHead>
              <TableHead>结果</TableHead>
              <TableHead>操作人</TableHead>
              <TableHead>时间</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {records.map((record) => {
              const name = packageNameFromFilename(record.filename)
              const books = record.wordbooks.map((book) => book.name).join('、')
              return (
                <TableRow key={record.id}>
                  <TableCell>
                    <p className="font-medium">
                      {record.sourceEnvironment === 'local' ? '本地' : '—'}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {record.method === 'push' ? `服务器推送 · ${record.pushKeyName}` : '手动上传'}
                    </p>
                  </TableCell>
                  <TableCell className="min-w-32 max-w-xs whitespace-normal">
                    <p className="font-medium wrap-anywhere">
                      {name ?? (books || record.filename)}
                    </p>
                    {name && books && <p className="text-xs wrap-anywhere">{books}</p>}
                    <p className="text-xs text-muted-foreground tabular-nums">
                      {formatExportSize(record.size)}
                    </p>
                  </TableCell>
                  <TableCell>
                    <ImportStatus status={record.status} />
                  </TableCell>
                  <TableCell>{record.actorName}</TableCell>
                  <TableCell className="tabular-nums text-muted-foreground">
                    {formatDateTime(record.createdAt)}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="outline"
                      size="sm"
                      render={<Link href={`${importHistoryPath}/${record.id}`} />}
                    >
                      {record.status === 'ready'
                        ? '打开预览'
                        : record.status === 'imported' || record.status === 'partial'
                          ? '查看结果'
                          : record.status === 'importing'
                            ? '查看进度'
                            : record.status === 'failed'
                              ? '查看问题'
                              : record.status === 'uploading' && record.method === 'upload'
                                ? '继续传输'
                                : '查看详情'}
                    </Button>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      ) : (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{query || status ? '没有符合条件的记录' : '还没有导入记录'}</EmptyTitle>
            <EmptyDescription>
              {query || status ? '调整或清除筛选条件后重试。' : '上传 .ctxa 内容包以开始检查。'}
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
          label="导入记录分页"
        />
      )}
    </div>
  )
}
