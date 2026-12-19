'use client'

import { usePathname, useSearchParams } from 'next/navigation'
import { type ReactNode, useOptimistic } from 'react'
import {
  PendingPanelSkeleton,
  pendingPanelProps,
  usePendingNavigation,
  usePendingTabs,
} from '@/components/pending-navigation'
import { RevisionStatusInline } from '@/components/status-badges'
import { Badge, BadgeLabel } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import type { RevisionStatus } from '@/modules/content/revision-state'

/** Visible caption above a linked selector; the trigger keeps its own accessible name. */
function SelectorField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <span className="text-sm text-muted-foreground">{label}</span>
      {children}
    </div>
  )
}

export type RevisionOption = {
  value: string
  label: string
  status: RevisionStatus
  source: string
  date: string
  /** Full source and creation time, shown on hover when the row is truncated. */
  detail: string
}

/** Source first, then version and status; in the list the source stretches so versions align. */
function RevisionOptionLabel({ option, inList }: { option: RevisionOption; inList?: boolean }) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-3">
      <span
        className={cn(
          'flex min-w-0 items-center gap-1.5 text-muted-foreground',
          inList && 'flex-1',
        )}
      >
        <span className="truncate">{option.source}</span>
        <span aria-hidden="true">·</span>
        <span className="shrink-0 tabular-nums">{option.date}</span>
      </span>
      <span className="shrink-0 tabular-nums">{option.label}</span>
      <RevisionStatusInline
        status={option.status}
        className={cn('shrink-0', inList && 'min-w-14')}
      />
    </span>
  )
}

export function WordRevisionSelect({
  value,
  options,
  adornment,
}: {
  value: string
  options: RevisionOption[]
  /** Marks shown beside the select for the selected revision, such as mock content. */
  adornment?: ReactNode
}) {
  const pathname = usePathname()
  const params = useSearchParams()
  const { navigate } = usePendingNavigation()
  const [shown, setShown] = useOptimistic(value)
  const shownOption = options.find((item) => item.value === shown)
  return (
    <SelectorField label="内容版本">
      <div className="flex min-w-0 items-center gap-2">
        <Select
          items={options}
          value={shown}
          onValueChange={(next) => {
            if (!next) return
            const query = new URLSearchParams(params.toString())
            query.set('revision', next)
            query.delete('question')
            navigate(`${pathname}?${query}`, { onStart: () => setShown(next) })
          }}
        >
          <SelectTrigger
            className="w-full min-w-0 sm:w-auto sm:min-w-44 sm:max-w-105"
            aria-label="内容版本"
            title={shownOption?.detail}
          >
            <SelectValue className="min-w-0">
              {(current: string) => {
                const option = options.find((item) => item.value === current)
                return option ? <RevisionOptionLabel option={option} /> : null
              }}
            </SelectValue>
          </SelectTrigger>
          <SelectContent className="w-auto min-w-(--anchor-width) max-w-[min(26.25rem,var(--available-width))]">
            <SelectGroup>
              {options.map((option) => (
                <SelectItem key={option.value} value={option.value} title={option.detail}>
                  <RevisionOptionLabel option={option} inList />
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        {adornment}
      </div>
    </SelectorField>
  )
}

export function WordDetailNavigation({
  tab,
  questionCount,
  openReportCount = 0,
  showTranslation,
  children,
}: {
  tab: 'reading' | 'questions' | 'history'
  questionCount: number
  /** Open learner reports in the viewed content line (ADR 0094). */
  openReportCount?: number
  showTranslation: boolean
  children: ReactNode
}) {
  const pathname = usePathname()
  const params = useSearchParams()
  const tabs = usePendingTabs(tab)
  const { navigate } = usePendingNavigation()
  const [translationShown, setTranslationShown] = useOptimistic(showTranslation)
  function hrefWith(key: string, value: string) {
    const query = new URLSearchParams(params.toString())
    query.set(key, value)
    return `${pathname}?${query}`
  }
  return (
    <Tabs
      value={tabs.tab}
      onValueChange={(value) => {
        if (value === 'reading' || value === 'questions' || value === 'history')
          tabs.select(value, hrefWith('tab', value))
      }}
      // Leave room for Card's outer ring without changing content alignment.
      className="-mx-px min-w-0 gap-6 overflow-x-clip px-px"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-2">
        <div className="max-w-full overflow-x-auto">
          <TabsList variant="line" motion="slide" className="gap-4 px-0">
            <TabsTrigger value="reading">词条与阅读</TabsTrigger>
            <TabsTrigger value="questions">
              练习题 · {questionCount}
              {openReportCount ? (
                <Badge variant="status" className="py-0" title="待处理反馈">
                  <BadgeLabel>{openReportCount}</BadgeLabel>
                  <span className="sr-only">条待处理反馈</span>
                </Badge>
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="history">版本与记录</TabsTrigger>
          </TabsList>
        </div>
        {tabs.tab !== 'history' ? (
          <label
            htmlFor="word-show-translation"
            className="flex items-center gap-2 text-sm text-muted-foreground"
          >
            <Checkbox
              id="word-show-translation"
              checked={translationShown}
              onCheckedChange={(checked) =>
                navigate(hrefWith('translation', checked ? 'show' : 'hide'), {
                  onStart: () => setTranslationShown(checked),
                })
              }
            />
            显示翻译
          </label>
        ) : null}
      </div>
      <TabsContent key={tabs.tab} value={tabs.tab} motion="slide">
        {tabs.switching ? (
          <PendingPanelSkeleton />
        ) : (
          <div {...pendingPanelProps(tabs.pending)}>{children}</div>
        )}
      </TabsContent>
    </Tabs>
  )
}

export function WordContentScopeSelect({
  purposeId,
  themeId,
  revisions,
}: {
  purposeId?: string
  themeId?: string
  revisions: Array<{
    id?: string
    purposeId: string
    purposeName: string
    themeId: string
    themeName: string
  }>
}) {
  const pathname = usePathname()
  const params = useSearchParams()
  const { navigate: navigateTo } = usePendingNavigation()
  const [scope, setScope] = useOptimistic({ purposeId, themeId })
  const purposes = [
    ...new Map(
      revisions.map((row) => [row.purposeId, { value: row.purposeId, label: row.purposeName }]),
    ).values(),
  ]
  const themes = [
    ...new Map(
      revisions
        .filter((row) => row.purposeId === scope.purposeId)
        .map((row) => [row.themeId, { value: row.themeId, label: row.themeName }]),
    ).values(),
  ]
  function navigate(purpose: string, theme?: string) {
    const query = contentScopeSearchParams(params.toString(), revisions, purpose, theme)
    navigateTo(`${pathname}?${query}`, {
      onStart: () => setScope({ purposeId: purpose, themeId: query.get('theme') ?? undefined }),
    })
  }
  return (
    <>
      <SelectorField label="学习用途">
        <Select
          items={purposes}
          value={scope.purposeId ?? null}
          onValueChange={(value) => {
            if (value) navigate(value)
          }}
        >
          <SelectTrigger className="w-full min-w-0" aria-label="学习用途">
            <SelectValue placeholder="学习用途" />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {purposes.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </SelectorField>
      <SelectorField label="内容主题">
        <Select
          items={themes}
          value={scope.themeId ?? null}
          onValueChange={(value) => {
            if (value && scope.purposeId) navigate(scope.purposeId, value)
          }}
        >
          <SelectTrigger className="w-full min-w-0" aria-label="内容主题">
            <SelectValue placeholder="内容主题" />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {themes.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </SelectorField>
    </>
  )
}

/** Scope changes discard incompatible content/question pointers while retaining list and tab state. */
export function contentScopeSearchParams(
  current: string,
  revisions: Array<{ id?: string; purposeId: string; themeId: string }>,
  purpose: string,
  theme?: string,
) {
  const first = revisions.find(
    (row) => row.purposeId === purpose && (!theme || row.themeId === theme),
  )
  const query = new URLSearchParams(current)
  query.set('purpose', purpose)
  query.delete('question')
  query.delete('revision')
  query.delete('theme')
  if (first) {
    query.set('theme', first.themeId)
    if (first.id) query.set('revision', first.id)
  }
  return query
}
