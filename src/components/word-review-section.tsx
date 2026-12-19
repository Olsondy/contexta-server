import { ArrowLeft } from 'lucide-react'
import Link from 'next/link'
import {
  approveWordRevisionAction,
  approveWordRevisionsAction,
  returnWordRevisionAction,
  returnWordRevisionsAction,
} from '@/app/dashboard/actions/content'
import { FilterForm } from '@/components/filter-form'
import { FilterSelect } from '@/components/filter-select'
import { PaginationBar } from '@/components/pagination-bar'
import { ReviewQueue } from '@/components/review-queue'
import { RevisionContent, RevisionGenerationDetails } from '@/components/revision-content'
import { Button } from '@/components/ui/button'
import { formatDateTime } from '@/lib/format'
import { type AdminRole, hasAdminPermission } from '@/modules/auth/roles'
import { getAdminGeneratedContentForRevision } from '@/modules/content/generation/admin-service'
import type { WordbookAssociationOptionDto } from '@/modules/content/generation/wordbook-service'
import { listReviewQueue } from '@/modules/content/service'
import { getRevisionTtsState } from '@/modules/content/tts/admin-query'

export type LearningPurposeOption = { id: string; code: string; name: string }

/** The review queue shown as the “审核队列” tab of word management. */
export async function WordReviewSection({
  actor,
  page,
  openedRevisionId,
  purpose,
  purposes,
  wordbookId,
  wordbooks,
}: {
  actor: { adminUserId: string; role: AdminRole }
  page: number
  /** The revision whose content sheet is open; only its full content is loaded. */
  openedRevisionId?: string
  /** The purpose chosen in the shared filter, if any. */
  purpose: LearningPurposeOption | null
  purposes: LearningPurposeOption[]
  wordbookId: string | undefined
  wordbooks: WordbookAssociationOptionDto[]
}) {
  const queue = await listReviewQueue({ page, wordbookId, purposeId: purpose?.id }, actor)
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
    (option) => !purpose || option.purposeCode === purpose.code,
  )
  const paginationParams: Record<string, string> = { tab: 'review' }
  if (purpose) paginationParams.purpose = purpose.code
  if (filteredWordbook) paginationParams.wordbook = filteredWordbook.id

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
      <FilterForm key={`${purpose?.code ?? ''}:${wordbookId ?? ''}`} aria-label="筛选待审核词条">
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
          name="wordbook"
          value={filteredWordbook?.id ?? ''}
          allLabel="全部词本"
          ariaLabel="所属词本"
          className="w-full md:w-56"
          options={wordbookOptions.map((option) => ({ value: option.id, label: option.name }))}
        />
      </FilterForm>
      <ReviewQueue
        key={`${queue.page}:${purpose?.code ?? ''}:${wordbookId ?? ''}`}
        total={queue.total}
        canApprove={canApprove}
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
        searchParams={paginationParams}
      />
    </div>
  )
}
