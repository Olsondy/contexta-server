import { ArrowLeft, Search } from 'lucide-react'
import Link from 'next/link'
import {
  approveWordRevisionAction,
  approveWordRevisionsAction,
  returnWordRevisionAction,
  returnWordRevisionsAction,
} from '@/app/dashboard/actions/content'
import { FilterChips, FilterForm } from '@/components/filter-form'
import { FilterSelect } from '@/components/filter-select'
import { PaginationBar } from '@/components/pagination-bar'
import { ReviewQueue } from '@/components/review-queue'
import { RevisionContent, RevisionGenerationDetails } from '@/components/revision-content'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { formatDateTime } from '@/lib/format'
import { type AdminRole, hasAdminPermission } from '@/modules/auth/roles'
import { getAdminGeneratedContentForRevision } from '@/modules/content/generation/admin-service'
import type { WordbookAssociationOptionDto } from '@/modules/content/generation/wordbook-service'
import { listReviewQueue, type ReviewQueueVersionFilter } from '@/modules/content/service'
import { getRevisionTtsState } from '@/modules/content/tts/admin-query'

export type LearningPurposeOption = { id: string; code: string; name: string }

/** Bulk approval takes at most 100 versions, so a page never holds more. */
export const reviewPageSizes = [20, 50, 100] as const

const versionOptions: { value: ReviewQueueVersionFilter; label: string }[] = [
  { value: 'latest', label: '最新版本' },
  { value: 'replaces_published', label: '线上待更新' },
  { value: 'outdated', label: '已有更新版本' },
]

/** The review queue shown as the “审核队列” tab of word management. */
export async function WordReviewSection({
  actor,
  page,
  pageSize,
  query,
  themeId,
  themes,
  version,
  openedRevisionId,
  purpose,
  purposes,
  wordbookId,
  wordbooks,
}: {
  actor: { adminUserId: string; role: AdminRole }
  page: number
  pageSize?: (typeof reviewPageSizes)[number]
  query: string
  themeId: string | undefined
  themes: Array<{ id: string; name: string }>
  version: ReviewQueueVersionFilter | undefined
  /** The revision whose content sheet is open; only its full content is loaded. */
  openedRevisionId?: string
  /** The purpose chosen in the shared filter, if any. */
  purpose: LearningPurposeOption | null
  purposes: LearningPurposeOption[]
  wordbookId: string | undefined
  wordbooks: WordbookAssociationOptionDto[]
}) {
  const queue = await listReviewQueue(
    { page, pageSize, wordbookId, purposeId: purpose?.id, themeId, query, version },
    actor,
  )
  // Full content is large and slow to assemble, so the queue loads it for the open sheet only.
  const opened = openedRevisionId
    ? queue.items.find((item) => item.revisionId === openedRevisionId)
    : undefined
  const [openedContent, openedAudio] = opened
    ? await Promise.all([
        getAdminGeneratedContentForRevision(opened.revisionId, actor),
        getRevisionTtsState(opened.revisionId, actor),
      ])
    : [null, null]
  const canApprove = hasAdminPermission(actor.role, { content: ['approve'] })
  const filteredWordbook = wordbooks.find((option) => option.id === wordbookId)
  const wordbookOptions = wordbooks.filter(
    (option) =>
      (!purpose || option.purposeCode === purpose.code) && (!themeId || option.themeId === themeId),
  )
  const resetParams = new URLSearchParams({ tab: 'review' })
  if (pageSize) resetParams.set('size', String(pageSize))
  const filterParams = Object.fromEntries(resetParams)
  if (purpose) filterParams.purpose = purpose.code
  if (themeId) filterParams.theme = themeId
  if (wordbookId) filterParams.wordbook = wordbookId
  if (query) filterParams.q = query
  if (version) filterParams.version = version
  const filterKey = `${purpose?.code ?? ''}:${themeId ?? ''}:${wordbookId ?? ''}:${query}:${version ?? ''}`

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {filteredWordbook ? (
        <Button
          variant="ghost"
          className="self-start"
          render={<Link href={`/dashboard/wordbooks/${filteredWordbook.id}`} />}
        >
          <ArrowLeft aria-hidden="true" data-icon="inline-start" />
          返回{filteredWordbook.name}
        </Button>
      ) : null}
      <ReviewQueue
        key={`${queue.page}:${queue.pageSize}:${filterKey}`}
        total={queue.total}
        filtered={Boolean(purpose || themeId || wordbookId || query || version)}
        canApprove={canApprove}
        // Stable keys, as in the word list: slot elements can reach the client as lazy chunks.
        toolbar={
          <FilterForm key={`filters:${filterKey}`} aria-label="筛选待审核词条">
            <FilterSelect
              name="purpose"
              value={purpose?.code ?? ''}
              allLabel="全部用途"
              ariaLabel="学习用途"
              className="w-full md:w-52"
              resetParams={['page', 'wordbook']}
              options={purposes.map((option) => ({ value: option.code, label: option.name }))}
            />
            <FilterSelect
              name="theme"
              value={themeId ?? ''}
              allLabel="全部主题"
              ariaLabel="内容主题"
              className="w-full md:w-44"
              resetParams={['page', 'wordbook']}
              options={themes.map((theme) => ({ value: theme.id, label: theme.name }))}
            />
            <FilterSelect
              name="wordbook"
              value={filteredWordbook?.id ?? ''}
              allLabel="全部词本"
              ariaLabel="所属词本"
              className="w-full md:w-56"
              options={wordbookOptions.map((option) => ({ value: option.id, label: option.name }))}
            />
            <Field className="min-w-0 w-full md:w-56">
              <FieldLabel htmlFor="review-query">单词</FieldLabel>
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <Search />
                </InputGroupAddon>
                <InputGroupInput
                  id="review-query"
                  name="q"
                  defaultValue={query}
                  placeholder="搜索单词，多个用逗号分隔"
                  aria-label="搜索单词"
                />
              </InputGroup>
            </Field>
            <FilterSelect
              name="version"
              value={version ?? ''}
              allLabel="全部版本"
              ariaLabel="版本"
              className="w-full md:w-40"
              options={versionOptions}
            />
          </FilterForm>
        }
        filterChips={
          <FilterChips
            key="filter-chips"
            resetHref={`/dashboard/words?${resetParams}`}
            searchParams={filterParams}
            filters={[
              { name: 'purpose', value: purpose?.code ?? '', label: `学习用途：${purpose?.name}` },
              {
                name: 'theme',
                value: themeId ?? '',
                label: `内容主题：${themes.find((theme) => theme.id === themeId)?.name ?? '未识别的主题'}`,
              },
              {
                name: 'wordbook',
                value: wordbookId ?? '',
                label: `所属词本：${filteredWordbook?.name ?? '未识别的词本'}`,
              },
              { name: 'q', value: query, label: `单词：${query}` },
              {
                name: 'version',
                value: version ?? '',
                label: `版本：${versionOptions.find((option) => option.value === version)?.label}`,
              },
            ]}
          />
        }
        approveSelectedAction={approveWordRevisionsAction}
        returnSelectedAction={returnWordRevisionsAction.bind(null, null)}
        opened={
          opened
            ? {
                revisionId: opened.revisionId,
                ipa: openedContent?.package.lexical.pronunciationText.ipa ?? null,
                mock: openedContent?.run?.provider === 'mock',
                content: openedContent ? (
                  <RevisionContent
                    content={openedContent}
                    audio={openedAudio}
                    questionsHref={`/dashboard/questions/${opened.wordId}?revision=${opened.revisionId}`}
                  />
                ) : null,
                generationDetails: openedContent ? (
                  <RevisionGenerationDetails content={openedContent} />
                ) : null,
              }
            : null
        }
        rows={queue.items.map((item) => {
          const canTransition = canApprove && item.readiness.ready
          return {
            revisionId: item.revisionId,
            revisionNumber: item.revisionNumber,
            wordHref: `/dashboard/words/${item.wordId}?revision=${item.revisionId}`,
            lemma: item.lemma,
            purposeName: `${item.purposeName} · ${item.themeName}`,
            wordbooks: item.wordbooks,
            submittedByName: item.submittedByName,
            submittedAt: formatDateTime(item.submittedAt),
            submittedByYou: item.submittedByAdminUserId === actor.adminUserId,
            note: item.note,
            operatorNote: item.operatorNote,
            contentHash: item.contentHash,
            hasContent: item.readiness.hasGeneratedContent,
            ready: item.readiness.ready,
            reasons: item.readiness.reasons,
            approveAction: canTransition
              ? approveWordRevisionAction.bind(null, item.revisionId, item.wordId)
              : null,
            // A version that fails its checks can still leave the queue by being returned.
            returnAction: canApprove
              ? returnWordRevisionAction.bind(null, item.revisionId, item.wordId)
              : null,
          }
        })}
      />
      <PaginationBar
        page={queue.page}
        pageSize={queue.pageSize}
        total={queue.total}
        searchParams={filterParams}
        pageSizeOptions={reviewPageSizes}
      />
    </div>
  )
}
