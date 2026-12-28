import { Bot, ChevronRight, ExternalLink, Search, SlidersHorizontal } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { CopyableId } from '@/components/agent/copyable-id'
import { AuditLogManagement } from '@/components/audit-log-management'
import { DateRangeFilter } from '@/components/date-range-filter'
import { type ActiveFilter, FilterChips } from '@/components/filter-form'
import { FilterSelect } from '@/components/filter-select'
import { PaginationBar } from '@/components/pagination-bar'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { businessDayBounds } from '@/lib/business-calendar'
import { formatDate, formatExactDateTime } from '@/lib/format'
import {
  type AuditLogDomain,
  auditLogDomains,
  auditLogFilterSchema,
  SYSTEM_AUDIT_ACTOR,
} from '@/modules/audit/contracts'
import { auditActionLabel, auditTargetTypeLabel } from '@/modules/audit/labels'
import {
  type AuditLogEntryDto,
  type AuditLogRecordDto,
  getAuditLogEntry,
  listAuditLogFilterOptions,
  listAuditLogs,
} from '@/modules/audit/query-service'
import { hasAdminPermission } from '@/modules/auth/roles'
import { requireAdminPermission } from '@/modules/auth/service'

export const metadata: Metadata = { title: '审计日志' }
type SearchParams = Promise<Record<string, string | string[] | undefined>>

const BASE = '/dashboard/settings/audit'
const filterKeys = ['domain', 'actor', 'from', 'to', 'id', 'action', 'targetType'] as const
type FilterKey = (typeof filterKeys)[number]
const datePattern = /^\d{4}-\d{2}-\d{2}$/u
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu
function readFilters(raw: Record<string, string | string[] | undefined>) {
  const values: Partial<Record<FilterKey, string>> = {}
  for (const key of filterKeys) {
    const value = raw[key]
    if (typeof value === 'string' && value.trim()) values[key] = value.trim()
  }
  return values
}

function domainLabel(domain: string | null) {
  return auditLogDomains.find((item) => item.value === domain)?.label ?? null
}

function shortId(value: string) {
  return uuidPattern.test(value) ? value.slice(0, 8) : value
}

function MetadataList({ entry }: { entry: AuditLogEntryDto }) {
  const fields =
    entry.metadata && typeof entry.metadata === 'object' && !Array.isArray(entry.metadata)
      ? Object.entries(entry.metadata as Record<string, unknown>)
      : []
  if (!fields.length) {
    return <p className="text-sm text-muted-foreground">本条记录没有附加的变更内容。</p>
  }
  return (
    <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[minmax(7rem,max-content)_minmax(0,1fr)]">
      {fields.map(([key, value]) => (
        <div key={key} className="contents">
          <dt className="font-mono text-xs leading-5 text-muted-foreground sm:leading-6">{key}</dt>
          <dd className="wrap-anywhere">
            {value === '[REDACTED]' ? (
              <span className="text-muted-foreground">已隐藏</span>
            ) : typeof value === 'object' && value !== null ? (
              <code className="font-mono text-xs">{JSON.stringify(value)}</code>
            ) : (
              String(value)
            )}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function EntryDetail({
  entry,
  filterHref,
}: {
  entry: AuditLogEntryDto
  filterHref: (id: string) => string
}) {
  return (
    <>
      <section className="grid gap-2">
        <h2 className="text-sm font-semibold">对象</h2>
        <div className="grid gap-3 rounded-xl border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>{entry.targetTypeLabel}</span>
            {entry.targetId ? (
              <span className="font-mono text-xs text-muted-foreground">
                {shortId(entry.targetId)}
              </span>
            ) : null}
          </div>
          {entry.targetId ? (
            <div className="flex flex-wrap gap-2">
              {entry.objectHref ? (
                <Button variant="outline" size="sm" render={<Link href={entry.objectHref} />}>
                  <ExternalLink data-icon="inline-start" />
                  打开{entry.targetTypeLabel}
                </Button>
              ) : null}
              <Button
                variant="outline"
                size="sm"
                render={<Link href={filterHref(entry.targetId)} scroll={false} />}
              >
                该对象的全部记录
              </Button>
            </div>
          ) : null}
        </div>
      </section>
      <section className="grid gap-2">
        <h2 className="text-sm font-semibold">变更内容</h2>
        <MetadataList entry={entry} />
        {entry.redactedFieldCount > 0 ? (
          <p className="text-sm text-muted-foreground">
            {entry.redactedFieldCount} 处敏感字段已在展示前隐藏。
          </p>
        ) : null}
      </section>
      {entry.requestId ? (
        <section className="grid gap-2">
          <h2 className="text-sm font-semibold">同一请求</h2>
          <p className="text-sm text-muted-foreground">
            这次操作共产生 {entry.sameRequestCount} 条记录。
          </p>
          <Button
            variant="outline"
            size="sm"
            className="w-fit"
            render={<Link href={filterHref(entry.requestId)} scroll={false} />}
          >
            查看同一请求的全部记录
          </Button>
        </section>
      ) : null}
      <Collapsible>
        <CollapsibleTrigger className="group flex min-h-8 items-center gap-1.5 text-sm font-semibold">
          <ChevronRight className="size-4 transition-transform group-data-panel-open:rotate-90 motion-reduce:transition-none" />
          技术标识
        </CollapsibleTrigger>
        <CollapsibleContent className="grid gap-1 pt-2">
          <CopyableId label="记录 ID" value={entry.id} />
          {entry.targetId ? <CopyableId label="对象 ID" value={entry.targetId} /> : null}
          {entry.requestId ? <CopyableId label="请求 ID" value={entry.requestId} /> : null}
          <CopyableId label="动作代码" value={entry.action} />
          <CopyableId label="对象类型代码" value={entry.targetType} />
        </CollapsibleContent>
      </Collapsible>
    </>
  )
}

function RecordRows({
  items,
  detailHref,
  filterHref,
}: {
  items: AuditLogRecordDto[]
  detailHref: (id: string) => string
  filterHref: (id: string) => string
}) {
  let previousDay = ''
  return items.flatMap((item) => {
    const time = formatExactDateTime(item.createdAt)
    const day = formatDate(item.createdAt)
    const separator =
      day !== previousDay ? (
        <TableRow key={`day-${item.id}`} className="bg-muted/50 hover:bg-muted/50">
          <TableCell
            colSpan={5}
            className="py-1.5 text-xs font-medium text-muted-foreground tabular-nums"
          >
            {day}
          </TableCell>
        </TableRow>
      ) : null
    previousDay = day
    return [
      separator,
      <TableRow key={item.id}>
        <TableCell className="tabular-nums text-muted-foreground">{time}</TableCell>
        <TableCell>
          {item.actor ? (
            item.actor.name
          ) : (
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <Bot aria-hidden="true" className="size-4" />
              系统
            </span>
          )}
        </TableCell>
        <TableCell>
          <div className="flex min-w-44 flex-col gap-0.5 whitespace-normal">
            <Link
              href={detailHref(item.id)}
              prefetch={false}
              scroll={false}
              data-audit-log-detail
              className="font-medium underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            >
              {item.actionLabel}
            </Link>
            {item.actionLabel !== item.action ? (
              <span className="font-mono text-xs text-muted-foreground">{item.action}</span>
            ) : null}
          </div>
        </TableCell>
        <TableCell>
          <div className="flex flex-wrap items-center gap-1.5">
            <span>{item.targetTypeLabel}</span>
            {item.targetId ? (
              <Link
                href={filterHref(item.targetId)}
                scroll={false}
                title="只看这个对象的记录"
                aria-label={`只看${item.targetTypeLabel} ${shortId(item.targetId)} 的记录`}
                className="rounded-sm px-1 font-mono text-xs text-muted-foreground underline-offset-4 hover:bg-accent-muted hover:text-accent-muted-foreground dark:hover:text-accent-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                {shortId(item.targetId)}
              </Link>
            ) : null}
          </div>
        </TableCell>
        <TableCell className="text-right">
          <Button
            variant="outline"
            size="sm"
            render={
              <Link
                href={detailHref(item.id)}
                prefetch={false}
                scroll={false}
                data-audit-log-detail
              />
            }
          >
            查看详情
          </Button>
        </TableCell>
      </TableRow>,
    ]
  })
}

export default async function AuditLogPage({ searchParams }: { searchParams: SearchParams }) {
  const session = await requireAdminPermission({ audit: ['read'] })
  const raw = await searchParams
  const filters = readFilters(raw)
  const page = Math.max(1, Math.trunc(Number(raw.page)) || 1)
  const logId = typeof raw.log === 'string' ? raw.log : ''
  const actor = { adminUserId: session.user.id, role: session.user.role }
  const canReadLearners = hasAdminPermission(session.user.role, { learner: ['read'] })
  const domains = auditLogDomains.filter((item) => item.value !== 'learner' || canReadLearners)
  // Hand-edited URLs may carry values no control can produce; ignore them like an unset filter.
  const validDomain = domains.some((item) => item.value === filters.domain)
    ? (filters.domain as AuditLogDomain)
    : undefined
  if (!validDomain) delete filters.domain
  if (filters.from && !datePattern.test(filters.from)) delete filters.from
  if (filters.to && !datePattern.test(filters.to)) delete filters.to

  // Validate here so a bad pasted value is explained next to the form, not as a crash page.
  const serviceFilter = {
    page,
    domain: validDomain,
    actor: filters.actor,
    action: filters.action,
    targetType: filters.targetType,
    id: filters.id,
    from: filters.from ? businessDayBounds(filters.from).start.toISOString() : undefined,
    to: filters.to
      ? new Date(businessDayBounds(filters.to).end.getTime() - 1).toISOString()
      : undefined,
  }
  const checked = auditLogFilterSchema.safeParse(serviceFilter)
  const issue = checked.success ? null : checked.error.issues[0]
  const invalidField = issue ? String(issue.path[0] ?? '') : null

  const [result, options, entry] = await Promise.all([
    checked.success
      ? listAuditLogs(serviceFilter, actor)
      : Promise.resolve({ items: [], total: 0, page: 1, pageSize: 50 }),
    listAuditLogFilterOptions(validDomain, actor),
    logId ? getAuditLogEntry(logId, actor) : null,
  ])

  const active = Object.fromEntries(
    Object.entries(filters).filter(([, value]) => value !== undefined),
  ) as Record<string, string>
  function hrefWith(changes: Partial<Record<FilterKey | 'page' | 'log', string | null>>) {
    const next = new URLSearchParams(active)
    if (page > 1) next.set('page', String(page))
    for (const [key, value] of Object.entries(changes)) {
      if (value === null || value === undefined) next.delete(key)
      else next.set(key, value)
    }
    return next.size ? `${BASE}?${next}` : BASE
  }
  const closeHref = hrefWith({ log: null })
  const detailHref = (id: string) => hrefWith({ log: id })
  const filterHref = (id: string) => hrefWith({ id, page: null, log: null })
  const filtered = Object.keys(active).length > 0

  const actorLabel =
    filters.actor === SYSTEM_AUDIT_ACTOR
      ? '系统'
      : (options.actors.find((item) => item.id === filters.actor)?.name ?? filters.actor)
  const chips: ActiveFilter[] = [
    {
      name: 'domain',
      value: filters.domain ?? '',
      label: domainLabel(filters.domain ?? null) ?? filters.domain ?? '',
    },
    { name: 'actor', value: filters.actor ?? '', label: `操作人：${actorLabel}` },
    {
      name: ['from', 'to'],
      value: `${filters.from ?? ''}${filters.to ?? ''}`,
      label: `${filters.from ?? '最早'} 至 ${filters.to ?? '今天'}`,
    },
    { name: 'id', value: filters.id ?? '', label: `ID：${shortId(filters.id ?? '')}` },
    {
      name: 'action',
      value: filters.action ?? '',
      label: `动作：${auditActionLabel(filters.action ?? '')}`,
    },
    {
      name: 'targetType',
      value: filters.targetType ?? '',
      label: `对象：${auditTargetTypeLabel(filters.targetType ?? '')}`,
    },
  ]
  const moreOpen = Boolean(filters.id || filters.action || filters.targetType)
  const actorOptions = [
    ...(options.hasSystemRecords ? [{ value: SYSTEM_AUDIT_ACTOR, label: '系统' }] : []),
    ...options.actors.map((item) => ({ value: item.id, label: item.name })),
  ]

  return (
    <AuditLogManagement
      logId={logId}
      title={entry?.actionLabel ?? '审计记录不可用'}
      description={
        entry ? (
          <span className="flex flex-wrap items-center gap-1.5">
            {entry.actor?.name ?? '系统'}
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{formatExactDateTime(entry.createdAt)}</span>
            {domainLabel(entry.domain) ? (
              <Badge variant="outline">
                <BadgeLabel>{domainLabel(entry.domain)}</BadgeLabel>
              </Badge>
            ) : null}
          </span>
        ) : null
      }
      detail={
        entry ? (
          <EntryDetail entry={entry} filterHref={filterHref} />
        ) : (
          <Alert>
            <AlertTitle>找不到这条审计记录</AlertTitle>
            <AlertDescription>请关闭详情，检查链接或重新筛选。</AlertDescription>
          </Alert>
        )
      }
      closeHref={closeHref}
    >
      <div className="flex min-w-0 flex-col gap-4">
        <h1 className="sr-only">审计日志</h1>
        <search aria-label="筛选审计记录">
          <Collapsible key={String(moreOpen)} defaultOpen={moreOpen} className="grid min-w-0">
            <div className="flex min-w-0 flex-wrap items-end gap-3">
              <FilterSelect
                name="domain"
                value={validDomain ?? ''}
                allLabel="全部领域"
                ariaLabel="领域"
                className="w-full sm:w-44"
                resetParams={['page', 'log', 'action', 'targetType']}
                options={domains.map((item) => ({ value: item.value, label: item.label }))}
              />
              <FilterSelect
                name="actor"
                value={filters.actor ?? ''}
                allLabel="全部操作人"
                ariaLabel="操作人"
                className="w-full sm:w-44"
                resetParams={['page', 'log']}
                options={actorOptions}
              />
              <DateRangeFilter
                key={`${filters.from ?? ''}|${filters.to ?? ''}`}
                legend="日期"
                from={filters.from}
                to={filters.to}
                resetParams={['page', 'log']}
              />
              <CollapsibleTrigger render={<Button variant="ghost" />} className="group/more">
                <SlidersHorizontal aria-hidden="true" data-icon="inline-start" />
                更多条件
                <ChevronRight
                  aria-hidden="true"
                  data-icon="inline-end"
                  className="transition-transform group-data-panel-open/more:rotate-90 motion-reduce:transition-none"
                />
              </CollapsibleTrigger>
            </div>
            <CollapsibleContent keepMounted className="pt-4">
              <div className="flex min-w-0 flex-wrap gap-3 border-t pt-4">
                <form
                  key={filters.id ?? ''}
                  method="get"
                  action={BASE}
                  className="grid w-full min-w-0 gap-2 sm:w-96"
                >
                  <FieldLabel htmlFor="audit-id">ID</FieldLabel>
                  {Object.entries(active)
                    .filter(([key]) => key !== 'id')
                    .map(([key, value]) => (
                      <input key={key} type="hidden" name={key} value={value} />
                    ))}
                  <InputGroup>
                    <InputGroupAddon align="inline-start">
                      <Search aria-hidden="true" />
                    </InputGroupAddon>
                    <InputGroupInput
                      id="audit-id"
                      name="id"
                      defaultValue={filters.id}
                      maxLength={invalidField === 'id' ? undefined : 160}
                      placeholder="粘贴对象、请求或记录 ID，按回车查找"
                      aria-invalid={invalidField === 'id' || undefined}
                      aria-describedby={issue ? 'audit-filter-error' : undefined}
                    />
                  </InputGroup>
                </form>
                <FilterSelect
                  name="action"
                  value={filters.action ?? ''}
                  allLabel="全部动作"
                  ariaLabel="动作"
                  className="w-full sm:w-64"
                  resetParams={['page', 'log']}
                  options={options.actions}
                />
                <FilterSelect
                  name="targetType"
                  value={filters.targetType ?? ''}
                  allLabel="全部对象"
                  ariaLabel="对象类型"
                  className="w-full sm:w-64"
                  resetParams={['page', 'log']}
                  options={options.targetTypes}
                />
              </div>
            </CollapsibleContent>
          </Collapsible>
        </search>
        {issue ? (
          <Alert variant="destructive" id="audit-filter-error">
            <AlertTitle>{issue.message}</AlertTitle>
            <AlertDescription>请检查后重新输入，其他筛选条件已保留。</AlertDescription>
          </Alert>
        ) : null}
        <FilterChips
          filters={chips}
          searchParams={active}
          resetHref={BASE}
          resetParams={['page', 'log']}
        />
        <div className="rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>时间</TableHead>
                <TableHead>操作人</TableHead>
                <TableHead>动作</TableHead>
                <TableHead>对象</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <RecordRows items={result.items} detailHref={detailHref} filterHref={filterHref} />
              {!result.items.length ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-12 text-center whitespace-normal">
                    <p>
                      {issue
                        ? '请先修正筛选条件'
                        : result.total > 0
                          ? '当前页没有审计记录'
                          : filtered
                            ? '没有符合条件的审计记录'
                            : '暂无审计记录'}
                    </p>
                    <p className="mt-2 text-sm text-muted-foreground">
                      {issue
                        ? '修正后会按新条件重新查找。'
                        : result.total > 0
                          ? '请返回前面的页码查看。'
                          : filtered
                            ? '调整或清除筛选条件后重试。'
                            : '管理端的操作会记录在这里。'}
                    </p>
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </div>
        <PaginationBar
          page={result.page}
          pageSize={result.pageSize}
          total={result.total}
          searchParams={active}
          unit="条"
          label="审计日志分页"
        />
      </div>
    </AuditLogManagement>
  )
}
