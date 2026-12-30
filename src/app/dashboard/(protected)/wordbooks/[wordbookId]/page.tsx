import { ArrowLeft, Pencil } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { addWordbookMembersAction } from '@/app/dashboard/actions/content'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Heading } from '@/components/ui/heading'
import { WordbookAddMembersDialog } from '@/components/wordbook-add-members-dialog'
import {
  type WordbookMemberPublish,
  type WordbookMemberSegment,
  WordbookMemberTable,
} from '@/components/wordbook-member-table'
import { WordbookMoreActions } from '@/components/wordbook-more-actions'
import { WordbookPublishing } from '@/components/wordbook-publishing'
import { WordbookReleaseHistory } from '@/components/wordbook-release-history'
import { WordbookSheet } from '@/components/wordbook-sheet'
import { getServerEnvironment } from '@/config/env'
import { formatDateTime, formatPriceYuan } from '@/lib/format'
import { hasAdminPermission } from '@/modules/auth/roles'
import { requireAdminPermission } from '@/modules/auth/service'
import { contentScopeLabel } from '@/modules/content/content-scope-presentation'
import { summarizeAudioKinds } from '@/modules/content/generation/tts-capabilities'
import { getWordbookGenerationPreview } from '@/modules/content/generation/wordbook-generation-service'
import {
  getWordbookDetail,
  hasActiveWordbookMemberAudioWork,
  searchWordbookMemberCandidates,
} from '@/modules/content/generation/wordbook-service'
import type { PublishPlanEntry } from '@/modules/content/release/publish-plan'
import {
  getWordbookPublishOverview,
  getWordbookPublishPlan,
  listWordbookReleaseHistory,
  type WordbookPublishPlan,
} from '@/modules/content/release/wordbook-publishing'
import { ContentServiceError } from '@/modules/content/service-contracts'
import { listWordPronunciationAudio } from '@/modules/content/tts/admin-query'
import { getActiveTtsExecutionPreview } from '@/modules/content/tts/governance-service'
import { contentTransferAccess } from '@/modules/content-transfer/access'
import { getWordbookStoreDetails } from '@/modules/purchases/store-settings'

export const metadata: Metadata = { title: '词本详情' }

type PageProps = {
  params: Promise<{ wordbookId: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function stringParam(value: string | string[] | undefined): string {
  return typeof value === 'string' ? value : ''
}

/** Members the next release would add or change; removals are listed in the publish sheet. */
function isPendingPublish(entry: { change: string }): boolean {
  return entry.change === 'add' || entry.change === 'update'
}

/** Members learners can read in the active release, whatever the next release does to them. */
function isPublished(entry: PublishPlanEntry): boolean {
  return entry.publishedRevisionNumber !== null
}

/** Where a member stands with learners: its published revision, or new in the next release. */
function memberPublish(entry: PublishPlanEntry | undefined): WordbookMemberPublish | null {
  if (!entry) return null
  if (entry.change === 'add') return { state: 'pending' }
  if (entry.publishedRevisionNumber === null) return null
  return { state: 'published', revisionNumber: entry.publishedRevisionNumber }
}

function pageParam(value: string | string[] | undefined): number {
  if (typeof value !== 'string') return 1
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 1
}

export default async function WordbookDetailPage({ params, searchParams }: PageProps) {
  const [{ wordbookId }, rawSearchParams, session] = await Promise.all([
    params,
    searchParams,
    requireAdminPermission({ content: ['read'] }),
  ])
  const actor = { adminUserId: session.user.id, role: session.user.role }
  const environment = getServerEnvironment()
  const memberQuery = stringParam(rawSearchParams.q)
  const memberPage = pageParam(rawSearchParams.page)
  const rawSegment = stringParam(rawSearchParams.segment)
  const segment: WordbookMemberSegment =
    rawSegment === 'review' ||
    rawSegment === 'pending' ||
    rawSegment === 'published' ||
    rawSegment === 'audio' ||
    rawSegment === 'unready'
      ? rawSegment
      : 'all'
  const adding = stringParam(rawSearchParams.add) === '1'
  const candidateQuery = stringParam(rawSearchParams.candidate)
  const showHistory = stringParam(rawSearchParams.history) === '1'
  const canManageMembers = hasAdminPermission(session.user.role, { content: ['update'] })
  const canPublish = hasAdminPermission(session.user.role, { content: ['publish'] })
  const publishing = canPublish && stringParam(rawSearchParams.publish) === '1'

  // Viewing the wordbook uses cheap checks; the full publish checks run only for the open publish
  // sheet, whose plan then also feeds the page, and again inside publishing itself (#173).
  const planPromise = (
    publishing
      ? getWordbookPublishPlan(wordbookId, actor)
      : getWordbookPublishOverview(wordbookId, actor)
  ).catch((error: unknown) => {
    if (error instanceof ContentServiceError) notFound()
    throw error
  })
  const generationPromise = getWordbookGenerationPreview(wordbookId, actor).catch(
    (error: unknown) => {
      if (error instanceof ContentServiceError) notFound()
      throw error
    },
  )
  const detailFor = (memberWordIds: string[] | undefined) =>
    getWordbookDetail(
      wordbookId,
      { memberQuery, memberArchived: 'active', memberPage, memberWordIds },
      actor,
    )
  // The default segment does not depend on the publish plan, so both load at once (#134).
  const [plan, wordbook, candidates, releases, activeWork, generationPreview] = await Promise.all([
    planPromise,
    segment === 'unready'
      ? generationPromise.then((preview) => detailFor(preview.unreadyWordIds))
      : segment === 'all'
        ? detailFor(undefined)
        : planPromise.then((loaded) => {
            const members = loaded.entries.filter((entry) => entry.inWordbook)
            return detailFor(
              segment === 'review'
                ? members
                    .filter((entry) => entry.revisionStatus === 'in_review')
                    .map((entry) => entry.wordId)
                : segment === 'pending'
                  ? members.filter(isPendingPublish).map((entry) => entry.wordId)
                  : segment === 'published'
                    ? members.filter(isPublished).map((entry) => entry.wordId)
                    : members.filter((entry) => entry.audioGaps > 0).map((entry) => entry.wordId),
            )
          }),
    adding && canManageMembers
      ? searchWordbookMemberCandidates(
          wordbookId,
          { query: candidateQuery, page: pageParam(rawSearchParams.candidatePage) },
          actor,
        )
      : null,
    showHistory ? listWordbookReleaseHistory(wordbookId, actor) : null,
    Promise.all([generationPromise, hasActiveWordbookMemberAudioWork(wordbookId, actor)]).then(
      ([preview, audioActive]) => preview.generatingWordIds.length > 0 || audioActive,
    ),
    generationPromise,
  ])
  const [store, ttsExecution, pronunciationByWord] = await Promise.all([
    getWordbookStoreDetails(actor, wordbookId),
    canManageMembers
      ? getActiveTtsExecutionPreview(environment.APP_ENV, actor)
      : ({ mode: 'unavailable' } as const),
    listWordPronunciationAudio(
      wordbook?.members.map((member) => member.wordId) ?? [],
      actor,
      new Map(plan.entries.map((entry) => [entry.wordId, entry.latestRevisionId])),
    ),
  ])
  // What "替换整本音频" covers: the latest revision of every member that is not archived.
  const wordbookAudioKinds = summarizeAudioKinds(
    plan.entries
      .filter(
        (entry) =>
          entry.inWordbook && entry.latestRevisionId && !entry.blockers.includes('word_archived'),
      )
      .map((entry) => entry.audioSlots),
  )
  if (!wordbook) notFound()
  const planByWord = new Map(plan.entries.map((entry) => [entry.wordId, entry]))
  const generatingWordIds = new Set(generationPreview.generatingWordIds)

  // Sheets live in the URL; closing one keeps the member filters and page.
  const baseParams = new URLSearchParams()
  if (memberQuery) baseParams.set('q', memberQuery)
  if (segment !== 'all') baseParams.set('segment', segment)
  if (wordbook.memberPage > 1) baseParams.set('page', String(wordbook.memberPage))
  const hrefWith = (changes: Record<string, string>) => {
    const next = new URLSearchParams(baseParams)
    for (const [name, value] of Object.entries(changes)) next.set(name, value)
    return next.size
      ? `/dashboard/wordbooks/${wordbookId}?${next}`
      : `/dashboard/wordbooks/${wordbookId}`
  }
  const closeHref = hrefWith({})

  return (
    <div data-slot="admin-page" className="flex min-w-0 flex-col gap-4">
      <Button variant="ghost" className="self-start" render={<Link href="/dashboard/wordbooks" />}>
        <ArrowLeft aria-hidden="true" data-icon="inline-start" />
        返回词本
      </Button>

      <WordbookPublishing
        title={<Heading title={wordbook.name} />}
        titleBadges={
          wordbook.archivedAt ? (
            <Badge variant="status">
              <BadgeDot tone="neutral" />
              <BadgeLabel>已归档</BadgeLabel>
            </Badge>
          ) : null
        }
        details={
          <dl className="grid gap-1.5 text-sm">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5">
              {[
                [
                  '用途 · 主题',
                  contentScopeLabel({
                    purposeName: wordbook.purposeName,
                    themeName: wordbook.themeName,
                  }),
                ],
                ['访问', wordbook.accessTier === 'paid' ? '付费' : '免费'],
                ...(wordbook.accessTier === 'paid' && !wordbook.archivedAt
                  ? [
                      [
                        '价位',
                        store.item
                          ? `${store.item.name} · ¥${formatPriceYuan(store.item.priceFen)}`
                          : '未指定价位',
                      ],
                      ['销售', store.reason ? `未在售 · ${store.reason}` : '在售'],
                    ]
                  : []),
              ].map(([label, value]) => (
                <div key={label} className="flex items-baseline gap-2">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </div>
            {wordbook.scenes.length > 0 ? (
              <div className="flex items-baseline gap-2">
                <dt className="shrink-0 text-muted-foreground">场景</dt>
                <dd className="min-w-0">{wordbook.scenes.join('、')}</dd>
              </div>
            ) : null}
          </dl>
        }
        editAction={
          <WordbookSheet
            mode="edit"
            pricing={wordbook.archivedAt ? undefined : store.editor}
            wordbookId={wordbook.id}
            defaultValues={{
              name: wordbook.name,
              titleEn: wordbook.titleEn ?? '',
              coverPresetKey: wordbook.coverPresetKey,
              purposeName: wordbook.purposeName,
              themeName: wordbook.themeName,
              description: wordbook.description ?? '',
              ...(hasAdminPermission(session.user.role, { learner: ['manage'] })
                ? { accessTier: wordbook.accessTier }
                : {}),
            }}
            trigger={
              <Button variant="outline">
                <Pencil aria-hidden="true" data-icon="inline-start" />
                编辑词本
              </Button>
            }
          />
        }
        moreActions={
          <WordbookMoreActions
            wordbookId={wordbook.id}
            archived={Boolean(wordbook.archivedAt)}
            archiveBlock={wordbook.archiveBlock}
            canArchive={canManageMembers}
            canExport={
              contentTransferAccess(getServerEnvironment().APP_ENV, session.user.role).canExport
            }
            canReadAudit={hasAdminPermission(session.user.role, { audit: ['read'] })}
            accessTier={wordbook.accessTier}
            canManageAccess={hasAdminPermission(session.user.role, { learner: ['manage'] })}
            audioReplace={
              canManageMembers && wordbookAudioKinds.length > 0
                ? { summary: wordbookAudioKinds, execution: ttsExecution }
                : null
            }
          />
        }
        wordbookId={wordbook.id}
        wordbookName={wordbook.name}
        plan={toPublishingSummary(plan)}
        publishPlan={publishing ? toPublishingPlan(plan) : null}
        publishHref={hrefWith({ publish: '1' })}
        closeHref={closeHref}
        canPublish={canPublish}
        historyHref={hrefWith({ history: '1' })}
        inReviewHref={`/dashboard/wordbooks/${wordbook.id}?segment=review#wordbook-members`}
        pendingHref={`/dashboard/wordbooks/${wordbook.id}?segment=pending#wordbook-members`}
        audioHref={`/dashboard/wordbooks/${wordbook.id}?segment=audio#wordbook-members`}
        unreadyHref={`/dashboard/wordbooks/${wordbook.id}?segment=unready#wordbook-members`}
        unreadyCount={generationPreview.unreadyWordIds.length}
      />

      <WordbookMemberTable
        wordbookId={wordbook.id}
        purposeId={wordbook.purposeId}
        themeId={wordbook.themeId}
        wordbookArchived={Boolean(wordbook.archivedAt)}
        members={wordbook.members.map((member) => {
          const entry = planByWord.get(member.wordId)
          return {
            ...member,
            generationPending: generatingWordIds.has(member.wordId),
            audio: entry?.audio ?? 'not_required',
            audioGaps: entry?.audioGaps ?? 0,
            audioGapAccents: entry?.audioGapAccents ?? [],
            audioSlots: entry?.audioSlots ?? [],
            publish: memberPublish(entry),
            pronunciation: pronunciationByWord[member.wordId],
          }
        })}
        memberPage={wordbook.memberPage}
        memberPageSize={wordbook.memberPageSize}
        memberTotal={wordbook.memberTotal}
        segment={segment}
        query={memberQuery}
        counts={{
          ...plan.counts,
          published: plan.entries.filter((entry) => entry.inWordbook && isPublished(entry)).length,
        }}
        canSubmitReview={hasAdminPermission(session.user.role, { content: ['submit_review'] })}
        canApprove={hasAdminPermission(session.user.role, { content: ['approve'] })}
        canManageMembers={canManageMembers}
        ttsExecution={ttsExecution}
        activeWork={activeWork}
        generationPreview={generationPreview}
      />

      {candidates ? (
        <WordbookAddMembersDialog
          wordbookName={wordbook.name}
          purposeName={wordbook.purposeName}
          themeName={wordbook.themeName}
          purposeId={wordbook.purposeId}
          themeId={wordbook.themeId}
          action={addWordbookMembersAction.bind(null, wordbook.id)}
          candidates={candidates.items}
          total={candidates.total}
          page={candidates.page}
          pageSize={candidates.pageSize}
          inWordbookCount={candidates.inWordbookCount}
          query={candidateQuery}
          closeHref={closeHref}
        />
      ) : null}
      {releases ? (
        <WordbookReleaseHistory
          wordbookName={wordbook.name}
          releases={releases.map((release) => ({
            ...release,
            discardedAt: release.discardedAt?.toISOString() ?? null,
            activatedAt: release.activatedAt ? formatDateTime(release.activatedAt) : null,
          }))}
          closeHref={closeHref}
          canPublish={canPublish}
          canRevoke={session.user.role === 'admin'}
          canReadAudit={hasAdminPermission(session.user.role, { audit: ['read'] })}
        />
      ) : null}
    </div>
  )
}

function toPublishingSummary(plan: WordbookPublishPlan) {
  const { entries: _entries, publishWordIds, ...summary } = toPublishingPlan(plan)
  return { ...summary, publishCount: publishWordIds.length }
}

function toPublishingPlan(plan: WordbookPublishPlan) {
  return {
    activeRelease: plan.activeRelease
      ? {
          ...plan.activeRelease,
          activatedAt: plan.activeRelease.activatedAt
            ? formatDateTime(plan.activeRelease.activatedAt)
            : null,
        }
      : null,
    publishedReleaseCount: plan.publishedReleaseCount,
    wordbookBlockers: plan.wordbookBlockers,
    // Kept members are listed only when they hold back a newer revision.
    entries: plan.entries.filter((entry) => entry.change !== 'keep' || entry.keepsPublished),
    publishWordIds: plan.publishWordIds,
    counts: plan.counts,
    hasChanges: plan.hasChanges,
  }
}
