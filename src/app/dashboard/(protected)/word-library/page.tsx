import { Search } from 'lucide-react'
import type { Metadata } from 'next'
import { type BaseWordPriorityColumn, BaseWordTable } from '@/components/base-word-table'
import { DateRangeFilter } from '@/components/date-range-filter'
import { FilterChips, FilterForm } from '@/components/filter-form'
import { FilterSelect } from '@/components/filter-select'
import { LearningPrioritySheet } from '@/components/learning-priority-sheet'
import { SuggestionFillButton } from '@/components/learning-priority-suggestion'
import { PaginationBar } from '@/components/pagination-bar'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { WordDialog } from '@/components/word-dialog'
import { businessDateRange, calendarDateParam } from '@/lib/business-calendar'
import { hasAdminPermission } from '@/modules/auth/roles'
import { requireAdminPermission } from '@/modules/auth/service'
import {
  multiScopePriorityFilters,
  type PriorityFilter,
  singleScopePriorityFilters,
} from '@/modules/content/learning-priority/domain'
import {
  getWordPriorityDetail,
  listPriorityScopeOptions,
  loadWordPriorityScopes,
  previewSuggestionFill,
  type WordPriorityScope,
} from '@/modules/content/learning-priority/service'
import {
  differsFromSuggestion,
  type PriorityCellView,
  type PrioritySheetView,
  type SuggestionView,
} from '@/modules/content/learning-priority/view'
import { wordlistSuggestion } from '@/modules/content/learning-priority/wordlist-reference'
import { type ArchivedFilter, listBaseWords } from '@/modules/content/service'
import { listWordPronunciationAudio } from '@/modules/content/tts/admin-query'
import { MAX_WORD_SEARCH_LENGTH } from '@/modules/content/word-rules'

export const metadata: Metadata = { title: '词条管理' }

const singleFilterLabels: Record<(typeof singleScopePriorityFilters)[number], string> = {
  all: '全部',
  high: '高',
  medium: '中',
  low: '低',
  unset: '未设置',
  differs: '与建议不同',
}
const multiFilterLabels: Record<(typeof multiScopePriorityFilters)[number], string> = {
  all: '全部',
  'has-unset': '有未设置',
  'has-differs': '有与建议不同',
  complete: '全部已设置',
}

function suggestionView(lemma: string): SuggestionView | null {
  const suggestion = wordlistSuggestion(lemma)
  return suggestion ? { level: suggestion.level, basisLabel: suggestion.basisLabel } : null
}

function priorityCell(
  scopes: WordPriorityScope[] | undefined,
  single: boolean,
  suggestion: SuggestionView | null,
): PriorityCellView {
  if (!scopes?.length) return { kind: 'unassigned' }
  if (single) {
    const [scope] = scopes
    return {
      kind: 'single',
      level: scope?.level ?? null,
      reasonZh: scope?.reasonZh ?? null,
      suggestion,
    }
  }
  const counts = { high: 0, medium: 0, low: 0 }
  for (const scope of scopes) if (scope.level) counts[scope.level] += 1
  return {
    kind: 'summary',
    total: scopes.length,
    set: counts.high + counts.medium + counts.low,
    counts,
    differs: scopes.filter((scope) => differsFromSuggestion(scope.level, suggestion)).length,
  }
}

export default async function WordRegistryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const session = await requireAdminPermission({ content: ['read'] })
  const raw = await searchParams
  const text = (name: string) => (typeof raw[name] === 'string' ? raw[name] : '')
  const query = text('q').trim().slice(0, MAX_WORD_SEARCH_LENGTH)
  const archived: ArchivedFilter =
    raw.archived === 'archived' || raw.archived === 'all' ? raw.archived : 'active'
  const from = calendarDateParam(raw.from)
  const to = calendarDateParam(raw.to)
  const rawPage = Number(text('page') || 1)
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1
  const actor = { adminUserId: session.user.id, role: session.user.role }

  const scopeOptions = await listPriorityScopeOptions(actor)
  const purpose = scopeOptions.find((option) => option.purposeId === text('purpose')) ?? null
  const theme = purpose?.themes.find((option) => option.themeId === text('theme')) ?? null
  const single = Boolean(purpose && theme)
  const allowedFilters: readonly PriorityFilter[] = single
    ? singleScopePriorityFilters
    : multiScopePriorityFilters
  const requested = text('priority') as PriorityFilter
  const priority: PriorityFilter = allowedFilters.includes(requested) ? requested : 'all'
  const range = { purposeId: purpose?.purposeId ?? null, themeId: theme?.themeId ?? null }

  const result = await listBaseWords(
    { query, archived, page, priorityRange: range, priority, ...businessDateRange(from, to) },
    actor,
  )
  const canCreate = hasAdminPermission(actor.role, { content: ['create'] })
  const canUpdate = hasAdminPermission(actor.role, { content: ['update'] })
  const [scopes, fill, pronunciationByWord] = await Promise.all([
    loadWordPriorityScopes(
      result.items.map((word) => word.id),
      range,
      actor,
    ),
    canUpdate
      ? previewSuggestionFill(
          { query, archived, range, priority, createdFrom: from, createdTo: to },
          actor,
        )
      : null,
    listWordPronunciationAudio(
      result.items.map((word) => word.id),
      actor,
    ),
  ])
  const filterParams: Record<string, string> = {
    ...(query ? { q: query } : {}),
    archived,
    ...(purpose ? { purpose: purpose.purposeId } : {}),
    ...(theme ? { theme: theme.themeId } : {}),
    ...(priority !== 'all' ? { priority } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  }
  const pageParams = { ...filterParams, ...(page > 1 ? { page: String(page) } : {}) }
  const hrefWith = (params: Record<string, string>) =>
    `/dashboard/word-library?${new URLSearchParams(params)}`
  const priorityColumn: BaseWordPriorityColumn = {
    cells: Object.fromEntries(
      result.items.map((word) => [
        word.id,
        priorityCell(scopes.get(word.id), single, suggestionView(word.lemma)),
      ]),
    ),
    scope:
      purpose && theme
        ? {
            purposeId: purpose.purposeId,
            purposeName: purpose.purposeName,
            themeId: theme.themeId,
            themeName: theme.themeName,
            wordbookNames: theme.wordbookNames,
          }
        : null,
    sheetHrefs: Object.fromEntries(
      result.items.map((word) => [word.id, hrefWith({ ...pageParams, priorityWord: word.id })]),
    ),
  }

  const detail = text('priorityWord')
    ? await getWordPriorityDetail(text('priorityWord'), actor)
    : null
  const sheetView: PrioritySheetView | null = detail
    ? {
        word: detail.word,
        suggestion: suggestionView(detail.word.lemma),
        scopes: detail.scopes.map((scope) => ({
          ...scope,
          updatedAt: scope.updatedAt ? scope.updatedAt.toISOString() : null,
        })),
      }
    : null

  const hasFilters = Boolean(
    query || archived !== 'active' || purpose || priority !== 'all' || from || to,
  )
  const isEmptyPage = result.items.length === 0 && result.total > 0
  const filterLabels: Record<string, string> = single ? singleFilterLabels : multiFilterLabels
  const scopeLabel = purpose
    ? `${purpose.purposeName} · ${theme ? theme.themeName : '全部主题'}`
    : ''
  // Theme names are unique across all themes (ADR 0113), so the name alone identifies one.
  const themeLabel = (option: (typeof scopeOptions)[number]['themes'][number]) => option.themeName

  return (
    <div data-slot="admin-page" className="flex min-w-0 flex-col gap-4">
      <h1 className="sr-only">词条管理</h1>
      <BaseWordTable
        pronunciationByWord={pronunciationByWord}
        key={JSON.stringify([
          filterParams,
          result.page,
          result.items.map((word) => [word.id, Boolean(word.archivedAt)]),
        ])}
        toolbar={
          <FilterForm aria-label="筛选词条" key={JSON.stringify(filterParams)}>
            <Field className="min-w-0 w-full md:w-60">
              <FieldLabel htmlFor="registry-query">单词</FieldLabel>
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <Search />
                </InputGroupAddon>
                <InputGroupInput
                  id="registry-query"
                  name="q"
                  type="search"
                  defaultValue={query}
                  maxLength={MAX_WORD_SEARCH_LENGTH}
                  placeholder="搜索单词，多个用逗号分隔"
                />
              </InputGroup>
            </Field>
            <FilterSelect
              name="purpose"
              value={purpose?.purposeId ?? ''}
              allLabel="全部用途"
              ariaLabel="用途"
              className="w-full md:w-36"
              resetParams={['page', 'theme', 'priority', 'priorityWord']}
              options={scopeOptions.map((option) => ({
                value: option.purposeId,
                label: option.purposeName,
              }))}
            />
            <FilterSelect
              name="theme"
              value={theme?.themeId ?? ''}
              allLabel="全部主题"
              ariaLabel="主题"
              className="w-full md:w-36"
              disabled={!purpose}
              resetParams={['page', 'priority', 'priorityWord']}
              options={(purpose?.themes ?? []).map((option) => ({
                value: option.themeId,
                label: themeLabel(option),
              }))}
            />
            <FilterSelect
              name="priority"
              value={priority === 'all' ? '' : priority}
              allLabel="全部"
              ariaLabel="优先级"
              className="w-full md:w-32"
              resetParams={['page', 'priorityWord']}
              options={allowedFilters
                .filter((value) => value !== 'all')
                .map((value) => ({ value, label: filterLabels[value] ?? value }))}
            />
            <DateRangeFilter
              key={`${from ?? ''}|${to ?? ''}`}
              legend="登记时间"
              from={from}
              to={to}
              resetParams={['page', 'priorityWord']}
            />
            <FilterSelect
              name="archived"
              value={archived}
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
        toolbarActions={
          fill || canCreate ? (
            <>
              {fill ? (
                <SuggestionFillButton
                  scopeLabel={scopeLabel || '全部用途 · 全部主题'}
                  fill={{
                    ...fill,
                    filter: {
                      q: query,
                      archived,
                      purpose: purpose?.purposeId ?? '',
                      theme: theme?.themeId ?? '',
                      priority,
                      from: from ?? '',
                      to: to ?? '',
                    },
                  }}
                />
              ) : null}
              {canCreate ? <WordDialog query={query} archived={archived} page={page} /> : null}
            </>
          ) : null
        }
        filterChips={
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <FilterChips
              resetHref="/dashboard/word-library"
              searchParams={filterParams}
              filters={[
                { name: 'q', value: query, label: `单词：${query}` },
                {
                  name: ['purpose', 'theme', 'priority'],
                  value: purpose?.purposeId ?? '',
                  label: `范围：${scopeLabel}`,
                },
                {
                  name: 'priority',
                  value: priority === 'all' ? '' : priority,
                  label: `优先级：${filterLabels[priority] ?? priority}`,
                },
                {
                  name: ['from', 'to'],
                  value: `${from ?? ''}${to ?? ''}`,
                  label: `登记时间：${from ?? '最早'} 至 ${to ?? '今天'}`,
                },
                {
                  name: 'archived',
                  value: archived,
                  defaultValue: 'active',
                  label: `归档状态：${archived === 'all' ? '全部状态' : '已归档'}`,
                },
              ]}
            />
            {theme ? (
              <p className="text-sm text-muted-foreground">
                对应词本 <span className="text-foreground">{theme.wordbookNames.join('、')}</span>
              </p>
            ) : null}
          </div>
        }
        items={result.items}
        canUpdate={canUpdate}
        query={query}
        archived={archived}
        page={page}
        priority={priorityColumn}
        emptyState={
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                {isEmptyPage
                  ? '当前页没有词条'
                  : hasFilters
                    ? '没有符合条件的词条'
                    : '还没有未归档词条'}
              </EmptyTitle>
              <EmptyDescription>
                {isEmptyPage
                  ? '返回第一页查看已有词条。'
                  : hasFilters
                    ? '调整或清除筛选条件后重试。'
                    : canCreate
                      ? '新建词条登记单词，或切换到全部状态查找已归档词条。'
                      : '词条登记后会显示在这里，也可以切换到全部状态查找。'}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        }
      />
      <PaginationBar
        page={result.page}
        pageSize={result.pageSize}
        total={result.total}
        searchParams={filterParams}
      />
      <LearningPrioritySheet
        detail={sheetView}
        closeHref={hrefWith(pageParams)}
        canUpdate={canUpdate}
        initialPurposeId={purpose?.purposeId ?? null}
      />
    </div>
  )
}
