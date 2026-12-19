import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import { z } from 'zod'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import {
  generationProviderCalls,
  releaseActivationCommands,
  releaseRevocations,
  wordbookReleaseItems,
  wordbookReleases,
  wordbooks,
  wordbookWords,
  wordLearningPriorities,
  wordRevisions,
  words,
} from '@/db/schema'
import { appendAuditLog, type DbHandle } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import { loadReviewReadiness } from '@/modules/content/review-readiness'
import {
  loadRevisionContentPackages,
  type RevisionContentPackage,
} from '@/modules/content/revision-content-service'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import {
  loadTtsDeliveryOverview,
  loadTtsDeliveryReadiness,
} from '@/modules/content/tts/delivery-readiness'
import { wordbookCoverPresetKeySchema } from '@/modules/content/wordbook-cover-presets'
import { getWordbookCover } from '@/modules/content/wordbook-cover-titles'
import type { ObjectStorageProvider } from '@/modules/object-storage'
import { snapshotAudioBindingHash } from './audio-delivery'
import { releaseContentSnapshotSchema } from './contracts'
import { classifyPublishPlan, type PublishPlan } from './publish-plan'
import {
  activateReleaseInTransaction,
  createReleaseDraftInTransaction,
  getReleaseReadiness,
  lockReleaseScope,
  resolveDraftItems,
} from './service'

type Environment = ReturnType<typeof getServerEnvironment>['APP_ENV']

const RELEASE_ITEM_LIMIT = 500

export type WordbookPublishBlocker =
  | 'wordbook_archived'
  | 'wordbook_title_en_missing'
  | 'wordbook_cover_missing'
  | 'wordbook_cover_invalid'

export type WordbookPublishPlan = PublishPlan & {
  wordbookId: string
  activeRelease: { id: string; version: number; activatedAt: Date | null; itemCount: number } | null
  /** Releases that were published at some point, including the active one. */
  publishedReleaseCount: number
  wordbookBlockers: WordbookPublishBlocker[]
}

/**
 * `full` runs every publish check and decides what is published. `overview` is for viewing the
 * wordbook (issue #173): it skips content packages, treats approved members as review-ready, uses
 * the package-free audio overview and leaves the production mock check to the full plan. It may
 * count a member as publishable that the full plan blocks (review checks, mock content, a damaged
 * package); audio gaps match the full plan whenever the member's package is valid.
 */
type PlanMode = 'full' | 'overview'

async function loadWordbookPublishPlan(
  wordbookId: string,
  environment: Environment,
  handle: DbHandle,
  storage: ObjectStorageProvider | undefined,
  mode: PlanMode = 'full',
): Promise<WordbookPublishPlan> {
  const [wordbook] = await handle
    .select({
      themeId: wordbooks.themeId,
      purposeId: wordbooks.purposeId,
      titleEn: wordbooks.titleEn,
      coverPresetKey: wordbooks.coverPresetKey,
      archivedAt: wordbooks.archivedAt,
    })
    .from(wordbooks)
    .where(eq(wordbooks.id, wordbookId))
    .limit(1)
  if (!wordbook) throw new ContentServiceError('词本不存在', 'NOT_FOUND')
  const releaseScope = and(
    eq(wordbookReleases.wordbookId, wordbookId),
    eq(wordbookReleases.environment, environment),
  )
  const [[active], [publishedCount], members] = await Promise.all([
    handle
      .select({
        id: wordbookReleases.id,
        version: wordbookReleases.version,
        activatedAt: wordbookReleases.activatedAt,
      })
      .from(wordbookReleases)
      .where(and(releaseScope, eq(wordbookReleases.status, 'active')))
      .limit(1),
    handle
      .select({ value: sql<number>`count(*)::int` })
      .from(wordbookReleases)
      .where(and(releaseScope, ne(wordbookReleases.status, 'draft'))),
    handle
      .select({
        wordId: wordbookWords.wordId,
        lemma: words.lemma,
        position: wordbookWords.position,
        archivedAt: wordbookWords.archivedAt,
      })
      .from(wordbookWords)
      .innerJoin(words, eq(words.id, wordbookWords.wordId))
      .where(eq(wordbookWords.wordbookId, wordbookId)),
  ])
  const publishedItems = active
    ? await handle
        .select({
          wordId: wordbookReleaseItems.wordId,
          lemma: words.lemma,
          revisionId: wordbookReleaseItems.wordRevisionId,
          revisionNumber: wordRevisions.revisionNumber,
          snapshot: wordbookReleaseItems.contentSnapshot,
        })
        .from(wordbookReleaseItems)
        .innerJoin(words, eq(words.id, wordbookReleaseItems.wordId))
        .innerJoin(wordRevisions, eq(wordRevisions.id, wordbookReleaseItems.wordRevisionId))
        .where(eq(wordbookReleaseItems.releaseId, active.id))
        .orderBy(asc(wordbookReleaseItems.position))
    : []
  const wordIds = [...new Set([...publishedItems, ...members].map((item) => item.wordId))]
  const revisions = wordIds.length
    ? await handle
        .select({
          revisionId: wordRevisions.id,
          wordId: wordRevisions.wordId,
          revisionNumber: wordRevisions.revisionNumber,
          status: wordRevisions.status,
          wordArchivedAt: words.archivedAt,
        })
        .from(wordRevisions)
        .innerJoin(words, eq(words.id, wordRevisions.wordId))
        .where(
          and(
            inArray(wordRevisions.wordId, wordIds),
            eq(wordRevisions.purposeId, wordbook.purposeId),
            eq(wordRevisions.themeId, wordbook.themeId),
          ),
        )
        .orderBy(desc(wordRevisions.revisionNumber))
    : []
  const latestByWord = new Map<
    string,
    {
      revisionId: string
      revisionNumber: number
      status: 'draft' | 'in_review' | 'approved'
      wordArchived: boolean
    }
  >()
  for (const revision of revisions) {
    if (latestByWord.has(revision.wordId)) continue
    latestByWord.set(revision.wordId, {
      revisionId: revision.revisionId,
      revisionNumber: revision.revisionNumber,
      status: revision.status,
      wordArchived: Boolean(revision.wordArchivedAt),
    })
  }
  const activeMemberIds = new Set(
    members.filter((member) => !member.archivedAt).map((member) => member.wordId),
  )
  const memberRevisions = [...latestByWord.entries()]
    .filter(([wordId]) => activeMemberIds.has(wordId))
    .map(([, latest]) => latest)
  const approvedIds = memberRevisions
    .filter((latest) => latest.status === 'approved')
    .map((latest) => latest.revisionId)
  const memberRevisionIds = memberRevisions.map((latest) => latest.revisionId)
  const packages =
    mode === 'full' ? await loadRevisionContentPackages(memberRevisionIds, handle) : null
  const [reviewReadyRevisionIds, audioByRevision, mockRevisionIds, priorityRows] =
    await Promise.all([
      packages
        ? loadReviewReadiness(approvedIds, handle, { preloadedPackages: packages }).then(
            (review) =>
              new Set(
                [...review.values()].filter((item) => item.ready).map((item) => item.revisionId),
              ),
          )
        : new Set(approvedIds),
      packages
        ? loadTtsDeliveryReadiness(memberRevisionIds, handle, storage, {
            verifyObjects: false,
            preloadedPackages: packages,
            forRelease: true,
          })
        : loadTtsDeliveryOverview(memberRevisionIds, handle, storage, true),
      packages && environment === 'production'
        ? loadMockRevisionIds(approvedIds, handle, packages)
        : new Set<string>(),
      wordIds.length
        ? handle
            .select({ wordId: wordLearningPriorities.wordId, level: wordLearningPriorities.level })
            .from(wordLearningPriorities)
            .where(
              and(
                inArray(wordLearningPriorities.wordId, wordIds),
                eq(wordLearningPriorities.purposeId, wordbook.purposeId),
                eq(wordLearningPriorities.themeId, wordbook.themeId),
              ),
            )
        : [],
    ])
  const currentPriorityByWord = new Map(priorityRows.map((row) => [row.wordId, row.level]))
  const wordbookBlockers: WordbookPublishBlocker[] = []
  if (wordbook.archivedAt) wordbookBlockers.push('wordbook_archived')
  if (!wordbook.titleEn?.trim()) wordbookBlockers.push('wordbook_title_en_missing')
  if (!wordbook.coverPresetKey) wordbookBlockers.push('wordbook_cover_missing')
  else if (!wordbookCoverPresetKeySchema.safeParse(wordbook.coverPresetKey).success)
    wordbookBlockers.push('wordbook_cover_invalid')
  return {
    ...classifyPublishPlan({
      publishedItems: publishedItems.map((item) => {
        const snapshot = releaseContentSnapshotSchema.parse(item.snapshot)
        return {
          ...item,
          audioBindingHash: snapshotAudioBindingHash(snapshot),
          learningPriority: snapshot.learningPriority,
        }
      }),
      members: members.map((member) => ({
        wordId: member.wordId,
        lemma: member.lemma,
        position: member.position,
        active: !member.archivedAt,
      })),
      latestByWord,
      reviewReadyRevisionIds,
      audioByRevision,
      mockRevisionIds,
      currentPriorityByWord,
    }),
    wordbookId,
    activeRelease: active ? { ...active, itemCount: publishedItems.length } : null,
    publishedReleaseCount: publishedCount?.value ?? 0,
    wordbookBlockers,
  }
}

/** Mock-generated content must never reach a production release. */
async function loadMockRevisionIds(
  revisionIds: readonly string[],
  handle: DbHandle,
  packages: ReadonlyMap<string, RevisionContentPackage | null>,
) {
  const callIdsByRevision = new Map<string, string[]>()
  for (const revisionId of revisionIds) {
    const content = packages.get(revisionId)
    const callIds = content?.packageValue.generationMetadata.providerCallIds ?? []
    if (callIds.length > 0) callIdsByRevision.set(revisionId, callIds)
  }
  const allCallIds = [...new Set([...callIdsByRevision.values()].flat())]
  const mockCalls = allCallIds.length
    ? await handle
        .select({ id: generationProviderCalls.id })
        .from(generationProviderCalls)
        .where(
          and(
            inArray(generationProviderCalls.id, allCallIds),
            eq(generationProviderCalls.provider, 'mock'),
          ),
        )
    : []
  const mockCallIds = new Set(mockCalls.map((call) => call.id))
  return new Set(
    [...callIdsByRevision.entries()]
      .filter(([, callIds]) => callIds.some((id) => mockCallIds.has(id)))
      .map(([revisionId]) => revisionId),
  )
}

export async function getWordbookPublishPlan(
  wordbookId: string,
  actor: ContentActor,
  storage?: ObjectStorageProvider,
): Promise<WordbookPublishPlan> {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看发布', 'INSUFFICIENT_PERMISSION')
  }
  const parsedId = z.uuid().safeParse(wordbookId)
  if (!parsedId.success) throw new ContentServiceError('词本标识不正确', 'VALIDATION_FAILED')
  return loadWordbookPublishPlan(parsedId.data, getServerEnvironment().APP_ENV, db, storage)
}

/** The plan for viewing a wordbook: same shape, cheap checks only (see `PlanMode`). */
export async function getWordbookPublishOverview(
  wordbookId: string,
  actor: ContentActor,
  storage?: ObjectStorageProvider,
): Promise<WordbookPublishPlan> {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看发布', 'INSUFFICIENT_PERMISSION')
  }
  const parsedId = z.uuid().safeParse(wordbookId)
  if (!parsedId.success) throw new ContentServiceError('词本标识不正确', 'VALIDATION_FAILED')
  return loadWordbookPublishPlan(
    parsedId.data,
    getServerEnvironment().APP_ENV,
    db,
    storage,
    'overview',
  )
}

/** The numbers a wordbook card shows (ADR 0106), read from the same plan as the detail page. */
export type WordbookPublishSummary = {
  /** Members that are live in the active release. */
  publishedMembers: number
  /** Members the next release would add or update; the detail page counts them the same way. */
  pending: number
}

export function summarizeWordbookPublishPlan(plan: PublishPlan): WordbookPublishSummary {
  return {
    publishedMembers: plan.entries.filter(
      (entry) => entry.inWordbook && entry.publishedRevisionNumber !== null,
    ).length,
    pending: plan.counts.add + plan.counts.update,
  }
}

/** Card summaries for one page of the wordbook list, using the cheap overview plan. */
export async function getWordbookPublishSummaries(
  wordbookIds: readonly string[],
  actor: ContentActor,
): Promise<Map<string, WordbookPublishSummary>> {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看发布', 'INSUFFICIENT_PERMISSION')
  }
  const environment = getServerEnvironment().APP_ENV
  const plans = await Promise.all(
    wordbookIds.map((wordbookId) =>
      loadWordbookPublishPlan(wordbookId, environment, db, undefined, 'overview'),
    ),
  )
  return new Map(plans.map((plan) => [plan.wordbookId, summarizeWordbookPublishPlan(plan)]))
}

const publishSchema = z.strictObject({
  wordbookId: z.uuid(),
  expectedActiveReleaseId: z.uuid().nullable(),
  /** The members the publisher saw on the confirmation sheet. */
  expectedWordIds: z.array(z.uuid()).max(RELEASE_ITEM_LIMIT * 2),
  confirmedRemovedWordIds: z.array(z.uuid()).max(RELEASE_ITEM_LIMIT).default([]),
  idempotencyKey: z.string().trim().min(8).max(160),
  releaseNotes: z.string().trim().max(500).optional(),
})

const wordbookBlockerMessages: Record<WordbookPublishBlocker, string> = {
  wordbook_archived: '已归档的词本不能发布',
  wordbook_title_en_missing: '词本缺少英文标题，补充后才能发布',
  wordbook_cover_missing: '词本缺少封面，补充后才能发布',
  wordbook_cover_invalid: '词本封面无效，请重新选择封面',
}

/**
 * Publishes a wordbook in one step: every member that is ready becomes the next release. The
 * release row and its activation share one transaction, so a failed check leaves no draft behind.
 */
export async function publishWordbook(
  rawInput: unknown,
  actor: ContentActor,
  storage?: ObjectStorageProvider,
) {
  if (!hasAdminPermission(actor.role, { content: ['publish'] })) {
    throw new ContentServiceError('当前角色无权发布内容', 'INSUFFICIENT_PERMISSION')
  }
  const parsed = publishSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw new ContentServiceError('请检查发布信息', 'VALIDATION_FAILED', {
      release: parsed.error.issues.map((issue) => issue.message),
    })
  }
  const input = parsed.data
  const environment = getServerEnvironment().APP_ENV
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`release-activation-command:${input.idempotencyKey}`}, 0))`,
    )
    const [priorCommand] = await tx
      .select({
        expectedActiveReleaseId: releaseActivationCommands.expectedActiveReleaseId,
        resultingActiveReleaseId: releaseActivationCommands.resultingActiveReleaseId,
        wordbookId: wordbookReleases.wordbookId,
      })
      .from(releaseActivationCommands)
      .innerJoin(wordbookReleases, eq(wordbookReleases.id, releaseActivationCommands.releaseId))
      .where(eq(releaseActivationCommands.idempotencyKey, input.idempotencyKey))
      .limit(1)
    if (priorCommand) {
      if (
        priorCommand.wordbookId !== input.wordbookId ||
        priorCommand.expectedActiveReleaseId !== input.expectedActiveReleaseId
      ) {
        throw new ContentServiceError('幂等键已用于其他发布命令', 'CONFLICT')
      }
      return { releaseId: priorCommand.resultingActiveReleaseId, idempotent: true }
    }
    await lockReleaseScope(tx, input.wordbookId, environment)
    const plan = await loadWordbookPublishPlan(input.wordbookId, environment, tx, storage)
    const [blocker] = plan.wordbookBlockers
    if (blocker) throw new ContentServiceError(wordbookBlockerMessages[blocker], 'INVALID_STATE')
    const invalidAudio = plan.entries.filter((entry) => entry.blockers.includes('audio_invalid'))
    if (invalidAudio.length > 0) {
      throw new ContentServiceError(
        '已绑定的音频文件异常，修复后再发布',
        'INVALID_STATE',
        Object.fromEntries(
          invalidAudio.map((entry) => [entry.lemma, ['音频文件异常，请重新生成或导入']]),
        ),
      )
    }
    if ((plan.activeRelease?.id ?? null) !== input.expectedActiveReleaseId) {
      throw new ContentServiceError('当前发布版本已变化，请刷新后重试', 'CONFLICT')
    }
    const expected = new Set(input.expectedWordIds)
    if (
      expected.size !== plan.publishWordIds.length ||
      plan.publishWordIds.some((wordId) => !expected.has(wordId))
    ) {
      throw new ContentServiceError('可发布的词条已变化，请刷新后重新确认', 'CONFLICT')
    }
    if (plan.publishWordIds.length === 0) {
      throw new ContentServiceError('没有可发布的词条', 'INVALID_STATE')
    }
    if (!plan.hasChanges) throw new ContentServiceError('没有待发布的变更', 'INVALID_STATE')
    if (plan.publishWordIds.length > RELEASE_ITEM_LIMIT) {
      throw new ContentServiceError(
        `一个发布版本最多包含 ${RELEASE_ITEM_LIMIT} 个词条，当前有 ${plan.publishWordIds.length} 个`,
        'INVALID_STATE',
      )
    }
    // A draft left over from the former draft workflow is reused, so version numbers stay gapless.
    const [openDraft] = await tx
      .select({ id: wordbookReleases.id })
      .from(wordbookReleases)
      .where(
        and(
          eq(wordbookReleases.wordbookId, input.wordbookId),
          eq(wordbookReleases.environment, environment),
          eq(wordbookReleases.status, 'draft'),
          isNull(wordbookReleases.discardedAt),
        ),
      )
      .for('update')
    const keep = plan.activeRelease
      ? {
          activeReleaseId: plan.activeRelease.id,
          wordIds: new Set(
            plan.entries.filter((entry) => entry.keepsPublished).map((entry) => entry.wordId),
          ),
        }
      : undefined
    let releaseId: string
    if (openDraft) {
      const items = await resolveDraftItems(tx, input.wordbookId, plan.publishWordIds, keep)
      await tx.delete(wordbookReleaseItems).where(eq(wordbookReleaseItems.releaseId, openDraft.id))
      await tx
        .insert(wordbookReleaseItems)
        .values(items.map((item) => ({ releaseId: openDraft.id, ...item })))
      await appendAuditLog(
        actor,
        {
          action: 'wordbook_release.draft_updated',
          targetType: 'wordbook_release',
          targetId: openDraft.id,
          metadata: { wordbookId: input.wordbookId, itemCount: items.length },
        },
        tx,
      )
      releaseId = openDraft.id
    } else {
      const draft = await createReleaseDraftInTransaction(
        tx,
        { wordbookId: input.wordbookId, wordIds: plan.publishWordIds, keep },
        actor,
        environment,
      )
      releaseId = draft.releaseId
    }
    try {
      return await activateReleaseInTransaction(
        tx,
        {
          releaseId,
          expectedActiveReleaseId: input.expectedActiveReleaseId,
          confirmedRemovedWordIds: input.confirmedRemovedWordIds,
          idempotencyKey: input.idempotencyKey,
          releaseNotes:
            input.releaseNotes ||
            `新增 ${plan.counts.add}，更新 ${plan.counts.update}，移除 ${plan.counts.remove}`,
        },
        actor,
        environment,
        storage,
      )
    } catch (error) {
      // Activation reads every audio object; name the words that failed instead of raw IDs.
      if (
        !(error instanceof ContentServiceError) ||
        error.code !== 'INVALID_STATE' ||
        !error.fieldErrors
      ) {
        throw error
      }
      const lemmaOf = new Map(plan.entries.map((entry) => [entry.wordId, entry.lemma]))
      throw new ContentServiceError(
        '部分内容没有通过发布检查，本次没有发布',
        'INVALID_STATE',
        Object.fromEntries(
          Object.entries(error.fieldErrors).map(([key, reasons]) => [
            lemmaOf.get(key) ?? key,
            reasons,
          ]),
        ),
      )
    }
  })
}

/** Published and formerly published releases of one wordbook, newest first; drafts are internal. */
export async function listWordbookReleaseHistory(wordbookId: string, actor: ContentActor) {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看发布', 'INSUFFICIENT_PERMISSION')
  }
  const environment = getServerEnvironment().APP_ENV
  const rows = await db
    .select({
      id: wordbookReleases.id,
      wordbookId: wordbooks.id,
      wordbookName: wordbooks.name,
      titleEn: wordbooks.titleEn,
      coverPresetKey: wordbooks.coverPresetKey,
      version: wordbookReleases.version,
      status: wordbookReleases.status,
      discardedAt: wordbookReleases.discardedAt,
      activatedAt: wordbookReleases.activatedAt,
      releaseNotes: wordbookReleases.releaseNotes,
      revocationId: releaseRevocations.id,
    })
    .from(wordbookReleases)
    .innerJoin(wordbooks, eq(wordbooks.id, wordbookReleases.wordbookId))
    .leftJoin(releaseRevocations, eq(releaseRevocations.releaseId, wordbookReleases.id))
    .where(
      and(
        eq(wordbookReleases.wordbookId, wordbookId),
        eq(wordbookReleases.environment, environment),
        ne(wordbookReleases.status, 'draft'),
      ),
    )
    .orderBy(desc(wordbookReleases.version))
  const readiness = await Promise.all(rows.map((row) => getReleaseReadiness(row.id, actor)))
  return rows.map(({ revocationId, coverPresetKey, ...row }, index) => {
    const result = readiness[index]
    if (!result) throw new Error('Release readiness result is missing')
    const cover = wordbookCoverPresetKeySchema.safeParse(coverPresetKey)
    return {
      ...row,
      coverUrl: cover.success
        ? getWordbookCover({
            wordbookId: row.wordbookId,
            coverPresetKey: cover.data,
            name: row.wordbookName,
            titleEn: row.titleEn,
          }).url
        : null,
      revoked: Boolean(revocationId),
      readiness: result,
    }
  })
}

/** The wordbook a release belongs to, for links that still point at a release ID. */
export async function findReleaseWordbookId(releaseId: string, actor: ContentActor) {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看发布', 'INSUFFICIENT_PERMISSION')
  }
  if (!z.uuid().safeParse(releaseId).success) return null
  const [row] = await db
    .select({ wordbookId: wordbookReleases.wordbookId })
    .from(wordbookReleases)
    .where(
      and(
        eq(wordbookReleases.id, releaseId),
        eq(wordbookReleases.environment, getServerEnvironment().APP_ENV),
      ),
    )
    .limit(1)
  return row?.wordbookId ?? null
}
