import { Search } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { z } from 'zod'
import { DateRangeFilter } from '@/components/date-range-filter'
import { FilterChips, FilterForm } from '@/components/filter-form'
import { FilterSelect } from '@/components/filter-select'
import {
  LearnerAccountActions,
  LearnerAccountSummary,
  LearnerEvents,
  LearnerSessionActions,
  LearnerSessions,
  learnerDisplayName,
  runtimeLabel,
} from '@/components/learner-detail-content'
import { LearnerEntitlements } from '@/components/learner-entitlements'
import { LearnerManagement } from '@/components/learner-management'
import { PaginationBar } from '@/components/pagination-bar'
import { LearnerAccountStatusBadge } from '@/components/status-badges'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { businessDateRange, calendarDateParam } from '@/lib/business-calendar'
import { formatDate, formatDateTime } from '@/lib/format'
import { hasAdminPermission } from '@/modules/auth/roles'
import { requireAdminPermission } from '@/modules/auth/service'
import { wechatSceneNames } from '@/modules/learner-identity/acquisition'
import type {
  AdminLearnerAcquisition,
  LearnerAccountStatus,
  LearnerActivityFilter,
} from '@/modules/learner-identity/contracts'
import { formatNetworkRegion } from '@/modules/learner-identity/network-region'
import { createProductionLearnerIdentityService } from '@/modules/learner-identity/production'
import {
  createWordbookEntitlementService,
  listEntitlementWordbooks,
} from '@/modules/wordbook-entitlements/service'

export const metadata: Metadata = { title: '学员管理' }
type SearchParams = Promise<Record<string, string | string[] | undefined>>

function parseParams(raw: Record<string, string | string[] | undefined>) {
  const query = typeof raw.q === 'string' ? raw.q : ''
  const rawStatus = typeof raw.status === 'string' ? raw.status : ''
  const statuses: LearnerAccountStatus[] = ['active', 'suspended', 'closurePending', 'closed']
  const page = Number(raw.page)
  const rawActivity = typeof raw.activity === 'string' ? raw.activity : ''
  const activities: LearnerActivityFilter[] = ['active7d', 'inactive30d', 'never']
  return {
    query,
    status: statuses.includes(rawStatus as LearnerAccountStatus)
      ? (rawStatus as LearnerAccountStatus)
      : undefined,
    activity: activities.includes(rawActivity as LearnerActivityFilter)
      ? (rawActivity as LearnerActivityFilter)
      : undefined,
    from: calendarDateParam(raw.from),
    to: calendarDateParam(raw.to),
    page: Number.isFinite(page) && page > 0 ? Math.trunc(page) : 1,
  }
}
const activityLabels: Record<LearnerActivityFilter, string> = {
  active7d: '7 天内学习过',
  inactive30d: '30 天未学习',
  never: '从未学习',
}
function acquisitionLabel(acquisition: AdminLearnerAcquisition | null | undefined) {
  if (!acquisition) return null
  if (acquisition.fromShareChallenge) return '分享挑战'
  if (acquisition.channel) return acquisition.channel
  if (acquisition.scene === null) return null
  return wechatSceneNames[acquisition.scene] ?? `场景 ${acquisition.scene}`
}

export default async function LearnersPage({ searchParams }: { searchParams: SearchParams }) {
  const session = await requireAdminPermission({ learner: ['read'] })
  const raw = await searchParams
  const params = parseParams(raw)
  const accountId = typeof raw.account === 'string' ? raw.account : ''
  const actor = { adminUserId: session.user.id, role: session.user.role }
  const service = createProductionLearnerIdentityService()
  const validAccount = Boolean(accountId && z.uuid().safeParse(accountId).success)
  const entitlementService = createWordbookEntitlementService()
  const [result, learner, entitlements, entitlementWordbooks] = await Promise.all([
    service.listLearners(
      {
        query: params.query,
        status: params.status,
        activity: params.activity,
        ...businessDateRange(params.from, params.to),
        page: params.page,
      },
      actor,
    ),
    validAccount ? service.getLearnerDetail(accountId, actor) : null,
    validAccount ? entitlementService.listAccountEntitlements(actor, accountId) : [],
    validAccount ? listEntitlementWordbooks() : [],
  ])
  const entitlementSummaries = await entitlementService.summarizeAccountEntitlements(
    actor,
    result.items.map((item) => item.accountId),
  )
  const canManage = hasAdminPermission(session.user.role, { learner: ['manage'] })
  const filterParams: Record<string, string> = {}
  if (params.query) filterParams.q = params.query
  if (params.status) filterParams.status = params.status
  if (params.activity) filterParams.activity = params.activity
  if (params.from) filterParams.from = params.from
  if (params.to) filterParams.to = params.to
  const listParams = new URLSearchParams(filterParams)
  if (params.page > 1) listParams.set('page', String(params.page))
  const closeHref = `/dashboard/learners${listParams.size ? `?${listParams}` : ''}`
  function detailHref(id: string) {
    const next = new URLSearchParams(listParams)
    next.set('account', id)
    return `/dashboard/learners?${next}`
  }
  const filtered = Boolean(
    params.query || params.status || params.activity || params.from || params.to,
  )
  return (
    <LearnerManagement
      accountId={accountId}
      name={learner ? learnerDisplayName(learner) : '账户详情不可用'}
      closeHref={closeHref}
      status={learner ? <LearnerAccountStatusBadge status={learner.status} /> : null}
      summary={
        learner ? (
          <>
            <LearnerAccountSummary learner={learner} canManage={canManage} />
            <LearnerEntitlements
              accountId={learner.accountId}
              entitlements={entitlements}
              wordbooks={entitlementWordbooks}
              canManage={canManage && learner.status !== 'closed'}
            />
          </>
        ) : (
          <Alert>
            <AlertTitle>找不到该学员</AlertTitle>
            <AlertDescription>请关闭详情，检查账户链接或重新搜索。</AlertDescription>
          </Alert>
        )
      }
      sessions={learner ? <LearnerSessions learner={learner} canManage={canManage} /> : null}
      events={learner ? <LearnerEvents learner={learner} /> : null}
      sessionActions={
        learner ? <LearnerSessionActions learner={learner} canManage={canManage} /> : null
      }
      actions={learner ? <LearnerAccountActions learner={learner} canManage={canManage} /> : null}
    >
      <div className="flex min-w-0 flex-col gap-4">
        <h1 className="sr-only">学员管理</h1>
        <FilterForm
          aria-label="筛选学员"
          resetParams={['page', 'account', 'tab']}
          key={JSON.stringify(filterParams)}
          action="/dashboard/learners"
        >
          <Field className="min-w-0 w-full md:w-56">
            <FieldLabel htmlFor="learners-query">昵称或账户 ID</FieldLabel>
            <InputGroup>
              <InputGroupAddon align="inline-start">
                <Search aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                id="learners-query"
                name="q"
                defaultValue={params.query}
                placeholder="搜索昵称或账户 ID，按回车查找"
                aria-label="搜索昵称或账户 ID"
              />
            </InputGroup>
          </Field>

          <FilterSelect
            name="status"
            value={params.status ?? ''}
            allLabel="全部状态"
            ariaLabel="账户状态"
            className="w-full md:w-36"
            options={[
              { value: 'active', label: '正常' },
              { value: 'suspended', label: '已停用' },
              { value: 'closurePending', label: '待关闭' },
              { value: 'closed', label: '已关闭' },
            ]}
          />
          <FilterSelect
            name="activity"
            value={params.activity ?? ''}
            allLabel="全部学习情况"
            ariaLabel="学习情况"
            className="w-full md:w-36"
            options={(Object.keys(activityLabels) as LearnerActivityFilter[]).map((value) => ({
              value,
              label: activityLabels[value],
            }))}
          />
          <DateRangeFilter
            key={`${params.from ?? ''}|${params.to ?? ''}`}
            legend="注册时间"
            from={params.from}
            to={params.to}
            resetParams={['page', 'account', 'tab']}
          />
        </FilterForm>
        <FilterChips
          resetHref="/dashboard/learners"
          searchParams={filterParams}
          resetParams={['page', 'account', 'tab']}
          filters={[
            { name: 'q', value: params.query, label: `昵称或账户 ID：${params.query}` },
            {
              name: 'status',
              value: params.status ?? '',
              label: `账户状态：${params.status === 'active' ? '正常' : params.status === 'suspended' ? '已停用' : params.status === 'closurePending' ? '待关闭' : '已关闭'}`,
            },
            {
              name: 'activity',
              value: params.activity ?? '',
              label: `学习情况：${params.activity ? activityLabels[params.activity] : ''}`,
            },
            {
              name: ['from', 'to'],
              value: `${params.from ?? ''}${params.to ?? ''}`,
              label: `注册时间：${params.from ?? '最早'} 至 ${params.to ?? '今天'}`,
            },
          ]}
        />
        <div className="rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>学员</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>会员与权益</TableHead>
                <TableHead>最近学习</TableHead>
                <TableHead>最近登录设备</TableHead>
                <TableHead>来源</TableHead>
                <TableHead>注册时间</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.items.map((item) => {
                const access = entitlementSummaries.get(item.accountId)
                const device = item.latestDevice
                const region = device ? formatNetworkRegion(device.networkRegion) : null
                const source = acquisitionLabel(item.acquisition)
                return (
                  <TableRow key={item.accountId}>
                    <TableCell>
                      <div className="flex min-w-48 max-w-72 flex-col whitespace-normal wrap-anywhere">
                        <Link
                          href={detailHref(item.accountId)}
                          prefetch={false}
                          scroll={false}
                          data-learner-detail
                          data-learner-name={learnerDisplayName(item)}
                          className="font-medium underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                        >
                          {learnerDisplayName(item)}
                        </Link>
                        <span className="mt-1 font-mono text-xs text-muted-foreground">
                          {item.accountId}
                        </span>
                        {item.maskedPhone && (
                          <span className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                            {item.maskedPhone}
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <LearnerAccountStatusBadge status={item.status} />
                    </TableCell>
                    <TableCell>
                      {access?.membershipExpiresAt || access?.wordbookCount ? (
                        <div className="flex flex-col">
                          {access.membershipExpiresAt && (
                            <span className="tabular-nums">
                              会员 · {formatDate(access.membershipExpiresAt)} 到期
                            </span>
                          )}
                          {access.wordbookCount > 0 && (
                            <span
                              className={
                                access.membershipExpiresAt ? 'text-xs text-muted-foreground' : ''
                              }
                            >
                              单本 × {access.wordbookCount}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-muted-foreground">免费</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex max-w-48 flex-col whitespace-normal">
                        {item.activitySummary?.lastLearnedAt ? (
                          <span className="tabular-nums">
                            {formatDateTime(item.activitySummary.lastLearnedAt)}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">未学习</span>
                        )}
                        {item.activitySummary?.currentWordbook && (
                          <span className="mt-0.5 truncate text-xs text-muted-foreground">
                            {item.activitySummary.currentWordbook.name}
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      {device ? (
                        <div className="flex min-w-40 flex-col whitespace-normal">
                          <span>
                            {device.client
                              ? `${runtimeLabel(device.client)} · ${device.client.appVersion}`
                              : '未记录设备'}
                          </span>
                          <span className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                            {region ? `${region} · ` : ''}
                            {formatDateTime(device.lastUsedAt)}
                          </span>
                        </div>
                      ) : (
                        <span className="text-muted-foreground">无记录</span>
                      )}
                    </TableCell>
                    <TableCell className={source ? '' : 'text-muted-foreground'}>
                      {source ?? '未记录'}
                    </TableCell>
                    <TableCell className="text-muted-foreground tabular-nums">
                      {formatDateTime(item.createdAt)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        render={
                          <Link
                            href={detailHref(item.accountId)}
                            prefetch={false}
                            scroll={false}
                            data-learner-detail
                            data-learner-name={learnerDisplayName(item)}
                          />
                        }
                      >
                        查看详情
                      </Button>
                    </TableCell>
                  </TableRow>
                )
              })}
              {!result.items.length && (
                <TableRow>
                  <TableCell colSpan={8} className="py-12 text-center whitespace-normal">
                    <p>
                      {result.total > 0
                        ? '当前页没有学员'
                        : filtered
                          ? '没有符合条件的学员'
                          : '暂无学员'}
                    </p>
                    <p className="mt-2 text-sm text-muted-foreground">
                      {result.total > 0
                        ? '请返回前面的页码查看。'
                        : filtered
                          ? '调整或清除筛选条件后重试。'
                          : '用户登录后，账户会显示在这里。'}
                    </p>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
        <PaginationBar
          page={result.page}
          pageSize={result.pageSize}
          total={result.total}
          searchParams={filterParams}
          unit="人"
          label="学员分页"
        />
      </div>
    </LearnerManagement>
  )
}
