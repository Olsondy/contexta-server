'use client'

import { ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { TtsBatchGenerationButton } from '@/components/tts-batch-generation-button'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import type { WordListItem, WordListTtsStatus, WordPurposeContent } from '@/modules/content/service'
import type { ActiveTtsExecutionPreview } from '@/modules/content/tts/contracts'
import type { WordGenerationProgress } from '@/modules/content/word-generation-query'

const generationOrder = ['running', 'pending', 'failed', 'cancelled'] as const
const generationLabels = {
  pending: '排队中',
  running: '生成中',
  failed: '生成失败',
  cancelled: '已取消',
  succeeded: '已生成',
} as const
const regenerationLabels = {
  ...generationLabels,
  pending: '等待重新生成',
  running: '重新生成中',
  failed: '重新生成失败',
} as const
const audioOrder = ['failed', 'stale', 'missing', 'running', 'pending'] as const
const audioLabels = {
  unconfigured: '待生成内容',
  missing: '缺失',
  stale: '需更新',
  pending: '等待生成',
  running: '生成中',
  failed: '生成失败',
  succeeded: '已生成',
} as const

export type WordGenerationRow = {
  purposeId: string
  purposeName: string
  themeId: string
  themeName: string
  content?: WordPurposeContent
  generation?: WordGenerationProgress
}

/** Include tasks without revisions, and imported revisions without generation history. */
export function wordGenerationRows(
  word: WordListItem,
  progress: WordGenerationProgress[],
  _purposeSelected: boolean,
  intendedScopes: Array<Omit<WordGenerationRow, 'content' | 'generation'>> = [],
): WordGenerationRow[] {
  const rows = new Map<string, WordGenerationRow>()
  for (const scope of intendedScopes) rows.set(`${scope.purposeId}:${scope.themeId}`, scope)
  for (const content of word.purposes) {
    rows.set(`${content.purposeId}:${content.themeId}`, {
      purposeId: content.purposeId,
      purposeName: content.purposeName,
      themeId: content.themeId,
      themeName: content.themeName,
      content,
    })
  }
  for (const generation of progress) {
    const row = rows.get(`${generation.purposeId}:${generation.themeId}`)
    rows.set(`${generation.purposeId}:${generation.themeId}`, {
      ...row,
      purposeId: generation.purposeId,
      purposeName: generation.purposeName,
      themeId: generation.themeId,
      themeName: generation.themeName,
      generation,
    })
  }
  return [...rows.values()].sort((a, b) => {
    const aTime = a.content?.hasContent
      ? a.content.revisionCreatedAt.getTime()
      : Number.NEGATIVE_INFINITY
    const bTime = b.content?.hasContent
      ? b.content.revisionCreatedAt.getTime()
      : Number.NEGATIVE_INFINITY
    if (aTime !== bTime) return bTime - aTime
    return (
      (b.content?.revisionNumber ?? 0) - (a.content?.revisionNumber ?? 0) ||
      a.purposeName.localeCompare(b.purposeName, 'zh-CN') ||
      a.themeName.localeCompare(b.themeName, 'zh-CN')
    )
  })
}

type StatusSummary = {
  status: WordGenerationProgress['status'] | WordListTtsStatus
  label: string
  count: number
}

function needsText(row: WordGenerationRow) {
  const status = row.generation?.status
  return (
    status === 'pending' ||
    status === 'running' ||
    status === 'failed' ||
    (status === 'cancelled' && !row.content?.hasContent)
  )
}

function needsAudio(row: WordGenerationRow) {
  return Boolean(
    row.content?.hasContent &&
      row.content.ttsStatus !== 'succeeded' &&
      row.content.ttsStatus !== 'unconfigured',
  )
}

export function summarizeWordGeneration(rows: WordGenerationRow[]) {
  const text: StatusSummary[] = []
  const audio: StatusSummary[] = []
  for (const status of generationOrder) {
    for (const hasContent of [false, true]) {
      const count = rows.filter(
        (row) =>
          needsText(row) &&
          row.generation?.status === status &&
          Boolean(row.content?.hasContent) === hasContent,
      ).length
      if (!count) continue
      const label = (hasContent ? regenerationLabels : generationLabels)[status]
      const existing = text.find((item) => item.label === label)
      if (existing) existing.count += count
      else text.push({ status, label, count })
    }
  }
  for (const status of audioOrder) {
    const count = rows.filter((row) => needsAudio(row) && row.content?.ttsStatus === status).length
    if (count) audio.push({ status, label: audioLabels[status], count })
  }
  return { text, audio }
}

export function summarizeCombinedGeneration(rows: WordGenerationRow[]) {
  const { text, audio } = summarizeWordGeneration(rows)
  const states = [...text, ...audio]
  const active: 'running' | 'pending' | null = states.some((item) => item.status === 'running')
    ? 'running'
    : states.some((item) => item.status === 'pending')
      ? 'pending'
      : null
  const unstarted =
    rows.length === 0 || rows.every((row) => !row.content?.hasContent && !row.generation)
  const needsAttention =
    !unstarted &&
    (states.some((item) => ['failed', 'cancelled', 'missing', 'stale'].includes(item.status)) ||
      rows.some(
        (row) =>
          !row.content?.hasContent &&
          !['pending', 'running'].includes(row.generation?.status ?? ''),
      ))
  return { active, needsAttention, unstarted }
}

function StatusLabel({
  status,
  label,
}: {
  status: StatusSummary['status'] | 'attention'
  label: string
}) {
  const tone =
    status === 'failed'
      ? 'destructive'
      : status === 'attention' || status === 'missing' || status === 'stale'
        ? 'warning'
        : status === 'succeeded'
          ? 'success'
          : status === 'running'
            ? 'accent'
            : 'neutral'
  return (
    <Badge variant="status">
      <BadgeDot tone={tone} active={status === 'running' || status === 'pending'} />
      <BadgeLabel>{label}</BadgeLabel>
    </Badge>
  )
}

export function WordContentAudioCell({
  row,
  canGenerateTts,
  ttsExecution,
}: {
  row: WordGenerationRow
  canGenerateTts: boolean
  ttsExecution: ActiveTtsExecutionPreview
}) {
  const content = row.content
  if (!content?.hasContent) return <>—</>
  const succeeded = content.ttsStatus === 'succeeded'
  return (
    <div className="flex flex-wrap items-center gap-2">
      {/* Playback lives on the detail page; a finished row only links to its audio task. */}
      {succeeded ? null : (
        <StatusLabel status={content.ttsStatus} label={audioLabels[content.ttsStatus]} />
      )}
      {content.latestTtsJobId ? (
        <Link
          href={`/dashboard/tasks?ttsJob=${content.latestTtsJobId}`}
          className="rounded-sm text-accent-strong underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
        >
          查看音频任务
        </Link>
      ) : succeeded ? (
        <span className="text-muted-foreground">{audioLabels.succeeded}</span>
      ) : null}
      {canGenerateTts && ['missing', 'stale', 'failed'].includes(content.ttsStatus) ? (
        <TtsBatchGenerationButton
          revisionIds={[content.revisionId]}
          triggerLabel={content.ttsStatus === 'stale' ? '更新音频' : '补全音频'}
          requiredAccents={['american', 'british']}
          execution={ttsExecution}
        />
      ) : null}
    </div>
  )
}

/** Shared detail body keeps task links and audio actions outside the popover trigger. */
export function WordGenerationDetails({
  rows,
  canGenerateTts,
  ttsExecution,
  lemma,
}: {
  rows: WordGenerationRow[]
  canGenerateTts: boolean
  ttsExecution: ActiveTtsExecutionPreview
  lemma: string
}) {
  const unresolved = rows.filter(
    (row) => !row.content?.hasContent || needsText(row) || needsAudio(row),
  )
  if (!unresolved.length) return null
  return (
    <ul className="divide-y" aria-label="各学习用途的生成明细">
      {unresolved.map((row) => {
        const { purposeId, purposeName, content, generation } = row
        return (
          <li
            key={`${purposeId}:${row.themeId}`}
            className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-2"
          >
            <span className="min-w-24 wrap-anywhere">{purposeName}</span>
            <div className="flex flex-col items-start gap-2">
              {needsText(row) && generation ? (
                <div className="flex flex-wrap items-center gap-2">
                  <StatusLabel
                    status={generation.status}
                    label={`内容${(content?.hasContent ? regenerationLabels : generationLabels)[generation.status]}`}
                  />
                  <Button
                    variant="link"
                    size="sm"
                    render={
                      <Link
                        href={`/dashboard/tasks?${new URLSearchParams({ batch: generation.batchId, q: lemma, view: 'history', focusRun: generation.runId })}#run-${generation.runId}`}
                      />
                    }
                    aria-label={`${purposeName}，查看内容生成任务`}
                  >
                    查看任务
                  </Button>
                </div>
              ) : !content?.hasContent ? (
                <StatusLabel status="unconfigured" label="内容待生成" />
              ) : null}
              {needsAudio(row) && content ? (
                <div className="flex flex-wrap items-center gap-2">
                  <StatusLabel
                    status={content.ttsStatus}
                    label={`音频${audioLabels[content.ttsStatus]}`}
                  />
                  {content.latestTtsJobId ? (
                    <Button
                      variant="link"
                      size="sm"
                      render={<Link href={`/dashboard/tasks?ttsJob=${content.latestTtsJobId}`} />}
                      aria-label={`${purposeName}，查看音频任务`}
                    >
                      查看任务
                    </Button>
                  ) : null}
                  {canGenerateTts && ['missing', 'stale', 'failed'].includes(content.ttsStatus) ? (
                    <TtsBatchGenerationButton
                      revisionIds={[content.revisionId]}
                      triggerLabel={content.ttsStatus === 'stale' ? '更新音频' : '补全音频'}
                      requiredAccents={['american', 'british']}
                      execution={ttsExecution}
                    />
                  ) : null}
                </div>
              ) : null}
            </div>
          </li>
        )
      })}
    </ul>
  )
}

export function WordGenerationProgressCell({
  word,
  progress,
  purposeSelected,
  canGenerateTts,
  ttsExecution,
  onExpand,
  intendedScopes = [],
}: {
  onExpand?: () => void
  intendedScopes?: Array<Omit<WordGenerationRow, 'content' | 'generation'>>
  word: WordListItem
  progress: WordGenerationProgress[]
  purposeSelected: boolean
  canGenerateTts: boolean
  ttsExecution: ActiveTtsExecutionPreview
}) {
  const rows = wordGenerationRows(word, progress, purposeSelected, intendedScopes)
  const summary = summarizeCombinedGeneration(rows)
  const settled = !summary.active && !summary.needsAttention
  const labels = [
    summary.active === 'running' ? '生成中' : summary.active === 'pending' ? '排队中' : null,
    summary.needsAttention ? '需处理' : null,
  ].filter(Boolean)
  const badges = (
    <span className="flex flex-wrap items-center gap-1.5">
      {summary.active ? (
        <StatusLabel
          status={summary.active}
          label={summary.active === 'running' ? '生成中' : '排队中'}
        />
      ) : null}
      {summary.needsAttention ? <StatusLabel status="attention" label="需处理" /> : null}
    </span>
  )
  if (onExpand)
    return (
      <button
        type="button"
        className="-mx-2 -my-1 inline-flex items-center rounded-md px-2 py-1 text-left outline-none hover:bg-accent-muted hover:text-accent-muted-foreground focus-visible:bg-accent-muted focus-visible:text-accent-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        onClick={onExpand}
        aria-label={`${word.lemma}，展开生成明细`}
      >
        {settled ? (
          <StatusLabel
            status={summary.unstarted ? 'unconfigured' : 'succeeded'}
            label={summary.unstarted ? '未开始' : '已完成'}
          />
        ) : (
          badges
        )}
      </button>
    )
  if (settled)
    return (
      <span className="inline-flex py-1.5">
        <StatusLabel
          status={summary.unstarted ? 'unconfigured' : 'succeeded'}
          label={summary.unstarted ? '未开始' : '已完成'}
        />
      </span>
    )
  return (
    <div className="flex flex-wrap items-center gap-2 py-1.5">
      {badges}
      <Popover>
        <PopoverTrigger
          render={<Button variant="ghost" size="sm" />}
          aria-label={`${word.lemma}，查看生成明细：${labels.join('，')}`}
        >
          明细
          <ChevronRight aria-hidden="true" className="size-3.5" />
        </PopoverTrigger>
        <PopoverContent
          align="start"
          side="bottom"
          sideOffset={8}
          aria-label={`${word.lemma} 各学习用途的生成状态`}
          className="max-h-(--available-height) w-fit max-w-[min(42rem,calc(100vw-2rem))] overflow-auto"
        >
          <PopoverTitle>
            <span lang="en" className="ctxa-type-word">
              {word.lemma}
            </span>{' '}
            · 生成状态
          </PopoverTitle>
          <WordGenerationDetails
            lemma={word.lemma}
            rows={rows}
            canGenerateTts={canGenerateTts && !word.archivedAt}
            ttsExecution={ttsExecution}
          />
        </PopoverContent>
      </Popover>
    </div>
  )
}
