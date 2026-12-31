import { Search } from 'lucide-react'
import type { Metadata } from 'next'
import { z } from 'zod'
import { DateRangeFilter } from '@/components/date-range-filter'
import { FilterChips, FilterForm } from '@/components/filter-form'
import { FilterSelect } from '@/components/filter-select'
import { PaginationBar } from '@/components/pagination-bar'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { WordLibraryTable } from '@/components/word-library-table'
import { WordLibraryTabs } from '@/components/word-library-tabs'
import { reviewPageSizes, WordReviewSection } from '@/components/word-review-section'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import { businessDateRange, calendarDateParam } from '@/lib/business-calendar'
import { hasAdminPermission } from '@/modules/auth/roles'
import { requireAdminPermission } from '@/modules/auth/service'
import {
  listWordbookAssociationOptions,
  listWordbookFilterPurposeOptions,
} from '@/modules/content/generation/wordbook-service'
import {
  type ArchivedFilter,
  countReviewQueue,
  listWordAudioPackageScope,
  listWords,
  reviewQueueVersionFilters,
  type WordContentStatusFilter,
  type WordQualityGradeFilter,
  wordQualityGradeFilters,
} from '@/modules/content/service'
import { listContentThemeOptions } from '@/modules/content/theme-service'
import { listWordPronunciationAudio } from '@/modules/content/tts/admin-query'
import { listRecentTtsBulkExportJobs } from '@/modules/content/tts/export-service'
import { getActiveTtsExecutionPreview } from '@/modules/content/tts/governance-service'
import { listRecentTtsImportJobs } from '@/modules/content/tts/import-service'
import {
  listWordbookContentScopes,
  listWordGenerationProgress,
} from '@/modules/content/word-generation-query'

export const metadata: Metadata = {
  title: '内容管理',
}

type SearchParams = Promise<Record<string, string | string[] | undefined>>

const contentStatusOptions: { value: WordContentStatusFilter; label: string }[] = [
  { value: 'draft', label: '草稿' },
  { value: 'in_review', label: '待审核' },
  { value: 'approved', label: '已批准' },
  { value: 'none', label: '暂无内容' },
]

const qualityGradeLabels: Record<WordQualityGradeFilter, string> = {
  low: '低质量（D、F）',
  A: 'A',
  B: 'B',
  C: 'C',
  D: 'D',
  F: 'F',
  unrated: '未评级',
}

function parseParams(searchParams: Record<string, string | string[] | undefined>) {
  const query = typeof searchParams.q === 'string' ? searchParams.q : ''
  const archived = typeof searchParams.archived === 'string' ? searchParams.archived : undefined
  const contentStatus = contentStatusOptions.find((option) => option.value === searchParams.status)
  const qualityGrade = wordQualityGradeFilters.find((grade) => grade === searchParams.grade)
  const page = Number(searchParams.page)
  return {
    purposeCode: typeof searchParams.purpose === 'string' ? searchParams.purpose : '',
    tab: searchParams.tab === 'review' ? ('review' as const) : ('all' as const),
    wordbookId: typeof searchParams.wordbook === 'string' ? searchParams.wordbook : undefined,
    revisionId: typeof searchParams.revision === 'string' ? searchParams.revision : undefined,
    query,
    themeId:
      typeof searchParams.theme === 'string' && z.uuid().safeParse(searchParams.theme).success
        ? searchParams.theme
        : undefined,
    archived: (['active', 'archived', 'all'].includes(archived ?? '')
      ? archived
      : 'active') as ArchivedFilter,
    contentStatus: contentStatus?.value,
    qualityGrade,
    openReports: searchParams.feedback === 'open',
    createdFrom: calendarDateParam(searchParams.from),
    createdTo: calendarDateParam(searchParams.to),
    page: Number.isFinite(page) && page > 0 ? Math.trunc(page) : 1,
    pageSize: reviewPageSizes.find((size) => String(size) === searchParams.size),
    reviewVersion: reviewQueueVersionFilters.find((version) => version === searchParams.version),
  }
}

function toSearchParams(values: Record<string, string | number | undefined>) {
  const params: Record<string, string> = {}
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== '') params[key] = String(value)
  }
  return params
}

export default async function WordsPage({ searchParams }: { searchParams: SearchParams }) {
  const session = await requireAdminPermission({ content: ['read'] })
  const params = parseParams(await searchParams)
  const actor = {
    adminUserId: session.user.id,
    role: session.user.role,
  }

  // Both tabs share the learning-purpose filter; the review count ignores it so the tab stays a to-do signal.
  const [purposes, wordbookOptions, reviewTotal, themeOptions] = await Promise.all([
    listWordbookFilterPurposeOptions(actor),
    listWordbookAssociationOptions(actor),
    countReviewQueue(actor),
    listContentThemeOptions(actor, { includeArchived: true }),
  ])
  const purpose = purposes.find((option) => option.code === params.purposeCode) ?? null
  if (params.tab === 'review') {
    return (
      <div data-slot="admin-page" className="flex min-w-0 flex-col gap-4">
        <h1 className="sr-only">内容管理</h1>
        <WordLibraryTabs tab="review" reviewCount={reviewTotal}>
          <WordReviewSection
            actor={actor}
            page={params.page}
            pageSize={params.pageSize}
            query={params.query}
            themeId={params.themeId}
            themes={themeOptions}
            version={params.reviewVersion}
            openedRevisionId={params.revisionId}
            purpose={purpose}
            purposes={purposes}
            wordbookId={params.wordbookId}
            wordbooks={wordbookOptions}
          />
        </WordLibraryTabs>
      </div>
    )
  }

  const environment = getServerEnvironment()
  const scope = {
    kind: 'word_filter' as const,
    query: params.query || undefined,
    purposeId: purpose?.id,
    themeId: params.themeId,
    archived: params.archived,
    contentStatus: params.contentStatus,
    qualityGrade: params.qualityGrade,
    openReports: params.openReports,
    createdFrom: params.createdFrom,
    createdTo: params.createdTo,
  }
  const wordFilters = { ...scope, ...businessDateRange(params.createdFrom, params.createdTo) }
  const canGenerateTts = hasAdminPermission(session.user.role, { content: ['update'] })
  const [result, ttsExecution, ttsBulkExports, ttsImports] = await Promise.all([
    listWords({ ...wordFilters, page: params.page }, actor),
    getActiveTtsExecutionPreview(environment.APP_ENV, actor),
    canGenerateTts ? listRecentTtsBulkExportJobs(actor) : [],
    canGenerateTts ? listRecentTtsImportJobs(actor) : [],
  ])
  const filteredHasContent =
    canGenerateTts &&
    (params.archived === 'archived' ||
      result.items.some(
        (word) => !word.archivedAt && word.purposes.some(({ hasContent }) => hasContent),
      ) ||
      (result.total > result.items.length &&
        (await listWordAudioPackageScope(wordFilters, db)).revisions.length > 0))

  const filterParams = toSearchParams({
    purpose: purpose?.code,
    q: params.query,
    theme: params.themeId,
    archived: params.archived,
    status: params.contentStatus,
    grade: params.qualityGrade,
    feedback: params.openReports ? 'open' : undefined,
    from: params.createdFrom,
    to: params.createdTo,
  })
  const hasFilters = Boolean(
    purpose ||
      params.query ||
      params.themeId ||
      params.archived !== 'active' ||
      params.contentStatus ||
      params.qualityGrade ||
      params.openReports ||
      params.createdFrom ||
      params.createdTo,
  )
  const isEmptyPage = result.items.length === 0 && result.total > 0
  // Grade and feedback filters keep only content lines that match, so pending scopes and
  // tasks without matching content stay out of the expanded rows.
  const contentFiltered = Boolean(params.qualityGrade || params.openReports)
  const matchingLines = new Set(
    result.items.flatMap((word) =>
      word.purposes.map((content) => `${word.id}:${content.purposeId}:${content.themeId}`),
    ),
  )
  const wordIds = result.items.map((word) => word.id)
  const [allIntendedScopesByWord, allGenerationProgressByWord, pronunciationByWord] =
    await Promise.all([
      listWordbookContentScopes(wordIds, actor, {
        purposeId: purpose?.id,
        themeId: params.themeId,
      }),
      listWordGenerationProgress(wordIds, purpose?.id, actor, {
        themeId: params.themeId,
      }),
      listWordPronunciationAudio(wordIds, actor),
    ])
  const intendedScopesByWord = contentFiltered ? {} : allIntendedScopesByWord
  const generationProgressByWord = contentFiltered
    ? Object.fromEntries(
        Object.entries(allGenerationProgressByWord).map(([wordId, progress]) => [
          wordId,
          progress.filter((item) =>
            matchingLines.has(`${wordId}:${item.purposeId}:${item.themeId}`),
          ),
        ]),
      )
    : allGenerationProgressByWord

  return (
    <div data-slot="admin-page" className="flex min-w-0 flex-col gap-4">
      <h1 className="sr-only">内容管理</h1>
      <WordLibraryTabs tab="all" reviewCount={reviewTotal}>
        <WordLibraryTable
          key={`${params.themeId ?? ''}:${purpose?.code ?? ''}:${params.query}:${params.archived}:${params.contentStatus ?? ''}:${params.qualityGrade ?? ''}:${params.openReports}:${params.createdFrom ?? ''}:${params.createdTo ?? ''}:${result.page}`}
          purposeSelected={Boolean(purpose)}
          generationProgressByWord={generationProgressByWord}
          pronunciationByWord={pronunciationByWord}
          intendedScopesByWord={intendedScopesByWord}
          canSubmitReview={hasAdminPermission(session.user.role, { content: ['submit_review'] })}
          canApprove={hasAdminPermission(session.user.role, { content: ['approve'] })}
          // Slot elements can reach the client as lazy chunks rendered beside siblings;
          // stable keys keep React from flagging them as unkeyed list children.
          toolbar={
            <FilterForm key="filters" aria-label="筛选词条">
              <FilterSelect
                name="purpose"
                value={purpose?.code ?? ''}
                allLabel="全部用途"
                ariaLabel="学习用途"
                className="w-full md:w-52"
                options={purposes.map((option) => ({ value: option.code, label: option.name }))}
              />
              <FilterSelect
                name="theme"
                value={params.themeId ?? ''}
                allLabel="全部主题"
                ariaLabel="内容主题"
                className="w-full md:w-44"
                options={themeOptions.map((theme) => ({ value: theme.id, label: theme.name }))}
              />
              <Field className="min-w-0 w-full md:w-56">
                <FieldLabel htmlFor="words-query">单词</FieldLabel>
                <InputGroup>
                  <InputGroupAddon align="inline-start">
                    <Search />
                  </InputGroupAddon>
                  <InputGroupInput
                    id="words-query"
                    name="q"
                    defaultValue={params.query}
                    placeholder="搜索单词，多个用逗号分隔"
                    aria-label="搜索单词"
                  />
                </InputGroup>
              </Field>
              <FilterSelect
                name="status"
                value={params.contentStatus ?? ''}
                allLabel="全部状态"
                ariaLabel="内容状态"
                className="w-full md:w-32"
                options={contentStatusOptions}
              />
              <FilterSelect
                name="grade"
                value={params.qualityGrade ?? ''}
                allLabel="全部等级"
                ariaLabel="内容质量等级"
                className="w-full md:w-40"
                options={wordQualityGradeFilters.map((grade) => ({
                  value: grade,
                  label: qualityGradeLabels[grade],
                }))}
              />
              <FilterSelect
                name="feedback"
                value={params.openReports ? 'open' : ''}
                allLabel="全部"
                ariaLabel="学员反馈"
                className="w-full md:w-36"
                options={[{ value: 'open', label: '有待处理反馈' }]}
              />
              <DateRangeFilter
                key={`${params.createdFrom ?? ''}|${params.createdTo ?? ''}`}
                legend="创建时间"
                from={params.createdFrom}
                to={params.createdTo}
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
          filterChips={
            <FilterChips
              key="filter-chips"
              resetHref="/dashboard/words"
              searchParams={filterParams}
              filters={[
                {
                  name: 'purpose',
                  value: purpose?.code ?? '',
                  label: `学习用途：${purpose?.name}`,
                },
                {
                  name: 'theme',
                  value: params.themeId ?? '',
                  label: `内容主题：${themeOptions.find((theme) => theme.id === params.themeId)?.name ?? '未识别的主题'}`,
                },
                { name: 'q', value: params.query, label: `单词：${params.query}` },
                {
                  name: 'status',
                  value: params.contentStatus ?? '',
                  label: `内容状态：${contentStatusOptions.find((option) => option.value === params.contentStatus)?.label}`,
                },
                {
                  name: 'grade',
                  value: params.qualityGrade ?? '',
                  label: `内容质量等级：${params.qualityGrade ? qualityGradeLabels[params.qualityGrade] : ''}`,
                },
                {
                  name: 'feedback',
                  value: params.openReports ? 'open' : '',
                  label: '学员反馈：有待处理反馈',
                },
                {
                  name: ['from', 'to'],
                  value: `${params.createdFrom ?? ''}${params.createdTo ?? ''}`,
                  label: `创建时间：${params.createdFrom ?? '最早'} 至 ${params.createdTo ?? '今天'}`,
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
          emptyState={
            <Empty>
              <EmptyHeader>
                <EmptyTitle>
                  {isEmptyPage ? '当前页没有词条' : hasFilters ? '没有符合条件的词条' : '暂无词条'}
                </EmptyTitle>
                <EmptyDescription>
                  {isEmptyPage
                    ? '返回第一页查看已有词条。'
                    : hasFilters
                      ? '调整或清除筛选条件后重试。'
                      : '登记词条后，可在这里管理它的内容。'}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          }
          items={result.items}
          wordbooks={wordbookOptions}
          canManageWordbooks={hasAdminPermission(session.user.role, { content: ['update'] })}
          canGenerateTts={canGenerateTts}
          ttsExecution={ttsExecution}
          ttsBulkExports={ttsBulkExports}
          ttsImports={ttsImports}
          bulkExportScope={scope}
          filteredHasContent={filteredHasContent}
          canDirectUploadTts={environment.OBJECT_STORAGE_BACKEND !== 'fake'}
        />

        <PaginationBar
          page={result.page}
          pageSize={result.pageSize}
          total={result.total}
          searchParams={filterParams}
        />
      </WordLibraryTabs>
    </div>
  )
}
