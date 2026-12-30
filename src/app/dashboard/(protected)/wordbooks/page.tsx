import { Search } from 'lucide-react'
import type { Metadata } from 'next'
import { DateRangeFilter } from '@/components/date-range-filter'
import { FilterChips, FilterForm } from '@/components/filter-form'
import { FilterSelect } from '@/components/filter-select'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { WordbookList } from '@/components/wordbook-list'
import { WordbookSheet } from '@/components/wordbook-sheet'
import { getServerEnvironment } from '@/config/env'
import { businessDateRange } from '@/lib/business-calendar'
import { hasAdminPermission } from '@/modules/auth/roles'
import { requireAdminPermission } from '@/modules/auth/service'
import { parseWordbookListSearchParams } from '@/modules/content/generation/wordbook-admin'
import {
  listWordbookCreatePurposeOptions,
  listWordbookFilterPurposeOptions,
  listWordbooks,
} from '@/modules/content/generation/wordbook-service'
import { getWordbookPublishSummaries } from '@/modules/content/release/wordbook-publishing'
import { listContentThemeOptions } from '@/modules/content/theme-service'
import { contentTransferAccess } from '@/modules/content-transfer/access'
import { getContentImportEntry } from '@/modules/content-transfer/import-service'
import { getWordbookPricingCatalog } from '@/modules/purchases/store-settings'

export const metadata: Metadata = { title: '词本管理' }

type SearchParams = Promise<Record<string, string | string[] | undefined>>

export default async function WordbooksPage({ searchParams }: { searchParams: SearchParams }) {
  const session = await requireAdminPermission({ content: ['read'] })
  const params = parseWordbookListSearchParams(await searchParams)
  const actor = { adminUserId: session.user.id, role: session.user.role }
  const canCreate = hasAdminPermission(session.user.role, { content: ['create'] })
  const canEdit = hasAdminPermission(session.user.role, { content: ['update'] })
  const canManageAccess = hasAdminPermission(session.user.role, { learner: ['manage'] })
  const canReadAudit = hasAdminPermission(session.user.role, { audit: ['read'] })
  const [result, purposeOptions, createPurposeOptions, createThemeOptions, pricing] =
    await Promise.all([
      listWordbooks(
        {
          query: params.query || undefined,
          purpose: params.purpose,
          archived: params.archived,
          access: params.access,
          ...businessDateRange(params.from, params.to),
          all: true,
        },
        actor,
      ),
      listWordbookFilterPurposeOptions(actor),
      listWordbookCreatePurposeOptions(actor),
      listContentThemeOptions(actor),
      getWordbookPricingCatalog(actor),
    ])
  const publishSummaries = await getWordbookPublishSummaries(
    result.items.map((wordbook) => wordbook.id),
    actor,
  )
  const stableParams: Record<string, string> = { archived: params.archived }
  if (params.query) stableParams.q = params.query
  if (params.purpose) stableParams.purpose = params.purpose
  if (params.access) stableParams.access = params.access
  if (params.from) stableParams.from = params.from
  if (params.to) stableParams.to = params.to
  const hasFilters = Boolean(
    params.query ||
      params.purpose ||
      params.access ||
      params.from ||
      params.to ||
      params.archived !== 'active',
  )

  const transfer = contentTransferAccess(getServerEnvironment().APP_ENV, session.user.role)
  const pendingImports = await getContentImportEntry({
    adminUserId: session.user.id,
    role: session.user.role,
  })

  return (
    <div data-slot="admin-page" className="flex min-w-0 flex-col gap-4">
      <h1 className="sr-only">词本管理</h1>
      <WordbookList
        items={result.items}
        publishSummaries={Object.fromEntries(publishSummaries)}
        grouped={!params.purpose}
        filterKey={JSON.stringify(stableParams)}
        canExport={transfer.canExport}
        pendingImports={pendingImports}
        canEdit={canEdit}
        canManageAccess={canManageAccess}
        canReadAudit={canReadAudit}
        pricing={pricing ?? undefined}
        filters={
          <FilterForm aria-label="筛选词本" key={JSON.stringify(stableParams)}>
            <Field className="min-w-0 w-full md:w-56">
              <FieldLabel htmlFor="wordbooks-query">词本名称</FieldLabel>
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <Search />
                </InputGroupAddon>
                <InputGroupInput
                  id="wordbooks-query"
                  name="q"
                  defaultValue={params.query}
                  placeholder="搜索词本名称，按回车查找"
                  aria-label="搜索词本"
                />
              </InputGroup>
            </Field>
            <FilterSelect
              name="purpose"
              value={params.purpose ?? ''}
              allLabel="全部学习用途"
              ariaLabel="学习用途"
              className="w-full md:w-44"
              options={purposeOptions.map((purpose) => ({
                value: purpose.code,
                label: purpose.name,
              }))}
            />
            <FilterSelect
              name="access"
              value={params.access ?? ''}
              allLabel="免费和付费"
              ariaLabel="访问"
              className="w-full md:w-32"
              options={[
                { value: 'free', label: '免费' },
                { value: 'paid', label: '付费' },
              ]}
            />
            <DateRangeFilter
              key={`${params.from ?? ''}|${params.to ?? ''}`}
              legend="创建时间"
              from={params.from}
              to={params.to}
            />
            <FilterSelect
              name="archived"
              value={params.archived}
              allLabel="全部状态"
              allValue="all"
              ariaLabel="归档状态"
              className="w-full md:w-32"
              options={[
                { value: 'active', label: '未归档' },
                { value: 'archived', label: '已归档' },
              ]}
            />
          </FilterForm>
        }
        createAction={
          canCreate ? (
            <WordbookSheet
              mode="create"
              purposeOptions={createPurposeOptions}
              themeOptions={createThemeOptions}
            />
          ) : null
        }
        chips={
          <FilterChips
            resetHref="/dashboard/wordbooks"
            searchParams={stableParams}
            filters={[
              { name: 'q', value: params.query, label: `词本：${params.query}` },
              {
                name: 'purpose',
                value: params.purpose ?? '',
                label: `学习用途：${purposeOptions.find((purpose) => purpose.code === params.purpose)?.name ?? '未识别的学习用途'}`,
              },
              {
                name: 'access',
                value: params.access ?? '',
                label: `访问：${params.access === 'paid' ? '付费' : '免费'}`,
              },
              {
                name: ['from', 'to'],
                value: `${params.from ?? ''}${params.to ?? ''}`,
                label: `创建时间：${params.from ?? '最早'} 至 ${params.to ?? '今天'}`,
              },
              {
                name: 'archived',
                value: params.archived,
                defaultValue: 'active',
                label: `归档状态：${params.archived === 'all' ? '全部状态' : '已归档'}`,
              },
            ]}
          />
        }
        empty={
          <Empty className="min-h-64 border">
            <EmptyHeader>
              <EmptyTitle>{hasFilters ? '没有符合条件的词本' : '还没有词本'}</EmptyTitle>
              <EmptyDescription>
                {hasFilters ? '调整或清除筛选条件后重试。' : '新建词本后，可添加词条。'}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        }
      />
    </div>
  )
}
