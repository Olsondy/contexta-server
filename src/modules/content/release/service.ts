import { and, asc, desc, eq, inArray, isNull, max, sql } from 'drizzle-orm'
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
  wordRevisions,
  words,
} from '@/db/schema'
import { appendAuditLog, type DbHandle, type DbTransaction } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import { loadReviewReadiness } from '@/modules/content/review-readiness'
import { loadRevisionContentPackage } from '@/modules/content/revision-content-service'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import { lockThemeForExistingContent } from '@/modules/content/theme-service'
import {
  loadTtsDeliveryReadiness,
  type TtsDeliveryReadiness,
} from '@/modules/content/tts/delivery-readiness'
import { wordbookCoverPresetKeySchema } from '@/modules/content/wordbook-cover-presets'
import type { ObjectStorageProvider } from '@/modules/object-storage'
import { releaseAudioBlockingReasons } from './audio-delivery'
import {
  classifyReleaseBaseline,
  diffReleaseItems,
  type ReleaseBaseline,
  releaseContentSnapshotSchema,
  releaseRemovalConfirmation,
} from './contracts'
import { buildReleaseContentSnapshotV3 } from './snapshot-builder'

const wordSelectionSchema = z
  .array(z.uuid())
  .min(1, '至少选择一个词条')
  .max(500, '一个 Release 最多包含 500 个词条')
  .refine((ids) => new Set(ids).size === ids.length, '同一词条不能重复出现')

const createDraftSchema = z.strictObject({
  wordbookId: z.uuid(),
  wordIds: wordSelectionSchema,
})

const updateDraftSchema = z.strictObject({
  releaseId: z.uuid(),
  wordIds: wordSelectionSchema,
})

const activationSchema = z.strictObject({
  releaseId: z.uuid(),
  expectedActiveReleaseId: z.uuid().nullable(),
  /** Members the publisher confirmed to take out of the current public release. */
  confirmedRemovedWordIds: z.array(z.uuid()).max(500).default([]),
  idempotencyKey: z.string().trim().min(8).max(160),
  releaseNotes: z.string().trim().min(1).max(500),
})

const discardSchema = z.strictObject({
  releaseId: z.uuid(),
  reason: z.string().trim().min(2).max(300),
})

const revokeSchema = z.strictObject({
  releaseId: z.uuid(),
  reasonCategory: z.enum(['copyright', 'safety', 'compliance', 'content_integrity']),
  explanation: z.string().trim().min(10).max(1000),
  confirmedWordbookName: z.string().trim().min(1).max(120),
})

export type ReleaseReadinessReasonCode =
  | 'release_not_found'
  | 'release_discarded'
  | 'release_revoked'
  | 'wordbook_archived'
  | 'wordbook_title_en_missing'
  | 'wordbook_cover_missing'
  | 'wordbook_cover_invalid'
  | 'release_empty'
  | 'member_inactive'
  | 'word_archived'
  | 'revision_not_latest'
  | 'revision_not_approved'
  | 'review_not_ready'
  | 'mock_content_in_production'
  | 'audio_missing'
  | 'audio_stale'
  | 'audio_asset_invalid'
  | 'audio_object_missing'
  | 'audio_object_invalid'
  | 'audio_storage_unavailable'
  | 'snapshot_invalid'

export type ReleaseReadiness = {
  ready: boolean
  releaseId: string
  expectedActiveReleaseId: string | null
  reasons: ReleaseReadinessReasonCode[]
  items: Array<{
    wordId: string
    revisionId: string
    position: number
    reasons: ReleaseReadinessReasonCode[]
  }>
  diff: ReturnType<typeof diffReleaseItems>
  /** Members of the current Active Release, before this release replaces it. */
  publicCount: number
  /** Display lemmas for every word in this release or the current Active Release. */
  labels: Record<string, string>
  /** Revision numbers for every revision in this release or the current Active Release. */
  revisionNumbers: Record<string, number>
}

type LoadedReleaseReadiness = ReleaseReadiness & {
  ttsDeliveryByRevision: Map<string, TtsDeliveryReadiness>
}

function validationError(error: z.ZodError): ContentServiceError {
  return new ContentServiceError('请检查发布信息', 'VALIDATION_FAILED', {
    release: error.issues.map((issue) => issue.message),
  })
}

function assertDraftPermission(actor: ContentActor): void {
  if (!hasAdminPermission(actor.role, { content: ['update'] })) {
    throw new ContentServiceError('当前角色无权编排发布草稿', 'INSUFFICIENT_PERMISSION')
  }
}

function assertPublishPermission(actor: ContentActor): void {
  if (!hasAdminPermission(actor.role, { content: ['publish'] })) {
    throw new ContentServiceError('当前角色无权发布内容', 'INSUFFICIENT_PERMISSION')
  }
}

export async function lockReleaseScope(tx: DbTransaction, wordbookId: string, environment: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`wordbook-release:${environment}:${wordbookId}`}, 0))`,
  )
}

/**
 * Resolves each word to its latest approved revision. Words in `keep` instead copy their item from
 * the active release unchanged, frozen snapshot included: their latest revision cannot be
 * published yet, so the published content stays until a replacement passes review (ADR 0112).
 */
export async function resolveDraftItems(
  tx: DbTransaction,
  wordbookId: string,
  wordIds: readonly string[],
  keep?: { activeReleaseId: string; wordIds: ReadonlySet<string> },
) {
  const memberships = await tx
    .select({ wordId: wordbookWords.wordId, archivedAt: wordbookWords.archivedAt })
    .from(wordbookWords)
    .where(
      and(eq(wordbookWords.wordbookId, wordbookId), inArray(wordbookWords.wordId, [...wordIds])),
    )
  if (
    memberships.length !== wordIds.length ||
    memberships.some((membership) => membership.archivedAt)
  ) {
    throw new ContentServiceError('只能选择当前词本中的活跃成员', 'INVALID_STATE')
  }
  const [wordbook] = await tx
    .select({ themeId: wordbooks.themeId, purposeId: wordbooks.purposeId })
    .from(wordbooks)
    .where(eq(wordbooks.id, wordbookId))
    .limit(1)
  if (!wordbook) throw new ContentServiceError('词本不存在', 'NOT_FOUND')
  const revisions = await tx
    .select({
      id: wordRevisions.id,
      wordId: wordRevisions.wordId,
      status: wordRevisions.status,
      revisionNumber: wordRevisions.revisionNumber,
      wordArchivedAt: words.archivedAt,
    })
    .from(wordRevisions)
    .innerJoin(words, eq(words.id, wordRevisions.wordId))
    .where(
      and(
        inArray(wordRevisions.wordId, [...wordIds]),
        eq(wordRevisions.purposeId, wordbook.purposeId),
        eq(wordRevisions.themeId, wordbook.themeId),
      ),
    )
    .orderBy(desc(wordRevisions.revisionNumber))
  const latestByWord = new Map<string, (typeof revisions)[number]>()
  for (const revision of revisions) {
    if (!latestByWord.has(revision.wordId)) latestByWord.set(revision.wordId, revision)
  }
  const keptWordIds = keep ? wordIds.filter((wordId) => keep.wordIds.has(wordId)) : []
  const keptItems =
    keep && keptWordIds.length > 0
      ? await tx
          .select({
            wordId: wordbookReleaseItems.wordId,
            wordRevisionId: wordbookReleaseItems.wordRevisionId,
            snapshotSchemaVersion: wordbookReleaseItems.snapshotSchemaVersion,
            snapshotHash: wordbookReleaseItems.snapshotHash,
            contentSnapshot: wordbookReleaseItems.contentSnapshot,
            frozenAt: wordbookReleaseItems.frozenAt,
          })
          .from(wordbookReleaseItems)
          .where(
            and(
              eq(wordbookReleaseItems.releaseId, keep.activeReleaseId),
              inArray(wordbookReleaseItems.wordId, keptWordIds),
            ),
          )
      : []
  const keptByWord = new Map(keptItems.map((item) => [item.wordId, item]))
  const kept = keptWordIds.map((wordId) => {
    const item = keptByWord.get(wordId)
    const position = wordIds.indexOf(wordId) + 1
    if (!item?.frozenAt || latestByWord.get(wordId)?.wordArchivedAt) {
      throw new ContentServiceError('保留的词条已不在当前发布版本中', 'CONFLICT', {
        [wordId]: ['revision_not_found'],
      })
    }
    return { ...item, position }
  })
  const selected = wordIds.flatMap((wordId, index) => {
    if (keep?.wordIds.has(wordId)) return []
    const revision = latestByWord.get(wordId)
    if (revision?.status !== 'approved' || revision.wordArchivedAt) {
      throw new ContentServiceError('所选词条必须具有当前最新且已批准的内容', 'INVALID_STATE', {
        [wordId]: [
          !revision
            ? 'revision_not_found'
            : revision.wordArchivedAt
              ? 'word_archived'
              : 'revision_not_approved',
        ],
      })
    }
    return [{ wordId, wordRevisionId: revision.id, position: index + 1 }]
  })
  const readiness = await loadReviewReadiness(
    selected.map((item) => item.wordRevisionId),
    tx,
  )
  const blocked = selected.filter((item) => !readiness.get(item.wordRevisionId)?.ready)
  if (blocked.length > 0) {
    throw new ContentServiceError(
      '所选内容尚未满足发布准备条件',
      'INVALID_STATE',
      Object.fromEntries(
        blocked.map((item) => [
          item.wordRevisionId,
          readiness.get(item.wordRevisionId)?.reasons ?? ['revision_not_found'],
        ]),
      ),
    )
  }
  return [...selected, ...kept].sort((left, right) => left.position - right.position)
}

export async function createWordbookReleaseDraft(rawInput: unknown, actor: ContentActor) {
  assertDraftPermission(actor)
  const parsed = createDraftSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError(parsed.error)
  const environment = getServerEnvironment().APP_ENV
  return db.transaction((tx) =>
    createReleaseDraftInTransaction(tx, parsed.data, actor, environment),
  )
}

/** Creates the draft inside a caller-owned transaction, so publishing can create and activate atomically. */
export async function createReleaseDraftInTransaction(
  tx: DbTransaction,
  input: {
    wordbookId: string
    wordIds: readonly string[]
    keep?: Parameters<typeof resolveDraftItems>[3]
  },
  actor: ContentActor,
  environment: ReturnType<typeof getServerEnvironment>['APP_ENV'],
) {
  await lockReleaseScope(tx, input.wordbookId, environment)
  const [wordbook] = await tx
    .select({ id: wordbooks.id, themeId: wordbooks.themeId, archivedAt: wordbooks.archivedAt })
    .from(wordbooks)
    .where(eq(wordbooks.id, input.wordbookId))
    .for('update')
  if (!wordbook) throw new ContentServiceError('词本不存在', 'NOT_FOUND')
  if (wordbook.archivedAt) throw new ContentServiceError('已归档词本不能创建发布', 'INVALID_STATE')
  await lockThemeForExistingContent(wordbook.themeId, actor, tx)
  const [openDraft] = await tx
    .select({ id: wordbookReleases.id })
    .from(wordbookReleases)
    .where(
      and(
        eq(wordbookReleases.wordbookId, wordbook.id),
        eq(wordbookReleases.environment, environment),
        eq(wordbookReleases.status, 'draft'),
        isNull(wordbookReleases.discardedAt),
      ),
    )
    .limit(1)
  if (openDraft) throw new ContentServiceError('当前词本已经有一个发布草稿', 'CONFLICT')
  const items = await resolveDraftItems(tx, wordbook.id, input.wordIds, input.keep)
  const [versionRow] = await tx
    .select({ value: max(wordbookReleases.version) })
    .from(wordbookReleases)
    .where(
      and(
        eq(wordbookReleases.wordbookId, wordbook.id),
        eq(wordbookReleases.environment, environment),
      ),
    )
  const version = (versionRow?.value ?? 0) + 1
  const [release] = await tx
    .insert(wordbookReleases)
    .values({
      wordbookId: wordbook.id,
      environment,
      version,
      createdByAdminUserId: actor.adminUserId,
    })
    .returning({ id: wordbookReleases.id })
  if (!release) throw new ContentServiceError('创建发布草稿失败', 'INVALID_STATE')
  await tx
    .insert(wordbookReleaseItems)
    .values(items.map((item) => ({ releaseId: release.id, ...item })))
  await appendAuditLog(
    actor,
    {
      action: 'wordbook_release.draft_created',
      targetType: 'wordbook_release',
      targetId: release.id,
      metadata: { wordbookId: wordbook.id, version, itemCount: items.length, environment },
    },
    tx,
  )
  return { releaseId: release.id, version }
}

export async function updateWordbookReleaseDraft(rawInput: unknown, actor: ContentActor) {
  assertDraftPermission(actor)
  const parsed = updateDraftSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError(parsed.error)
  const environment = getServerEnvironment().APP_ENV
  return db.transaction(async (tx) => {
    const [releaseIdentity] = await tx
      .select({ wordbookId: wordbookReleases.wordbookId })
      .from(wordbookReleases)
      .where(
        and(
          eq(wordbookReleases.id, parsed.data.releaseId),
          eq(wordbookReleases.environment, environment),
        ),
      )
    if (!releaseIdentity) {
      throw new ContentServiceError('发布草稿不存在', 'NOT_FOUND')
    }
    await lockReleaseScope(tx, releaseIdentity.wordbookId, environment)
    const [release] = await tx
      .select()
      .from(wordbookReleases)
      .where(
        and(
          eq(wordbookReleases.id, parsed.data.releaseId),
          eq(wordbookReleases.environment, environment),
        ),
      )
      .for('update')
    if (!release) throw new ContentServiceError('发布草稿不存在', 'NOT_FOUND')
    if (release.status !== 'draft' || release.discardedAt) {
      throw new ContentServiceError('已发布或废弃的 Release 不可修改', 'INVALID_STATE')
    }
    const items = await resolveDraftItems(tx, release.wordbookId, parsed.data.wordIds)
    await tx.delete(wordbookReleaseItems).where(eq(wordbookReleaseItems.releaseId, release.id))
    await tx
      .insert(wordbookReleaseItems)
      .values(items.map((item) => ({ releaseId: release.id, ...item })))
    await tx
      .update(wordbookReleases)
      .set({ updatedAt: new Date() })
      .where(eq(wordbookReleases.id, release.id))
    await appendAuditLog(
      actor,
      {
        action: 'wordbook_release.draft_updated',
        targetType: 'wordbook_release',
        targetId: release.id,
        metadata: { wordbookId: release.wordbookId, itemCount: items.length },
      },
      tx,
    )
    return { releaseId: release.id, itemCount: items.length }
  })
}

async function loadReleaseReadiness(
  releaseId: string,
  environment: ReturnType<typeof getServerEnvironment>['APP_ENV'],
  handle: DbHandle,
  storage?: ObjectStorageProvider,
): Promise<LoadedReleaseReadiness> {
  const [release] = await handle
    .select({
      id: wordbookReleases.id,
      wordbookId: wordbookReleases.wordbookId,
      status: wordbookReleases.status,
      discardedAt: wordbookReleases.discardedAt,
      titleEn: wordbooks.titleEn,
      coverPresetKey: wordbooks.coverPresetKey,
      themeId: wordbooks.themeId,
      purposeId: wordbooks.purposeId,
      wordbookArchivedAt: wordbooks.archivedAt,
    })
    .from(wordbookReleases)
    .innerJoin(wordbooks, eq(wordbooks.id, wordbookReleases.wordbookId))
    .where(and(eq(wordbookReleases.id, releaseId), eq(wordbookReleases.environment, environment)))
    .limit(1)
  const emptyDiff = diffReleaseItems([], [])
  if (!release) {
    return {
      ready: false,
      releaseId,
      expectedActiveReleaseId: null,
      reasons: ['release_not_found'],
      items: [],
      diff: emptyDiff,
      publicCount: 0,
      labels: {},
      revisionNumbers: {},
      ttsDeliveryByRevision: new Map(),
    }
  }
  const [items, activeRows, revocations] = await Promise.all([
    handle
      .select({
        wordId: wordbookReleaseItems.wordId,
        revisionId: wordbookReleaseItems.wordRevisionId,
        position: wordbookReleaseItems.position,
        snapshot: wordbookReleaseItems.contentSnapshot,
        snapshotSchemaVersion: wordbookReleaseItems.snapshotSchemaVersion,
        snapshotHash: wordbookReleaseItems.snapshotHash,
        frozenAt: wordbookReleaseItems.frozenAt,
      })
      .from(wordbookReleaseItems)
      .where(eq(wordbookReleaseItems.releaseId, release.id))
      .orderBy(asc(wordbookReleaseItems.position)),
    handle
      .select({ id: wordbookReleases.id })
      .from(wordbookReleases)
      .where(
        and(
          eq(wordbookReleases.wordbookId, release.wordbookId),
          eq(wordbookReleases.environment, environment),
          eq(wordbookReleases.status, 'active'),
        ),
      )
      .limit(1),
    handle
      .select({ id: releaseRevocations.id })
      .from(releaseRevocations)
      .where(eq(releaseRevocations.releaseId, release.id))
      .limit(1),
  ])
  const activeId = activeRows[0]?.id ?? null
  const currentItems = activeId
    ? await handle
        .select({
          wordId: wordbookReleaseItems.wordId,
          revisionId: wordbookReleaseItems.wordRevisionId,
          position: wordbookReleaseItems.position,
          snapshotHash: wordbookReleaseItems.snapshotHash,
        })
        .from(wordbookReleaseItems)
        .where(eq(wordbookReleaseItems.releaseId, activeId))
        .orderBy(asc(wordbookReleaseItems.position))
    : []
  const reasons: ReleaseReadinessReasonCode[] = []
  if (release.discardedAt) reasons.push('release_discarded')
  if (revocations.length > 0) reasons.push('release_revoked')
  if (release.wordbookArchivedAt) reasons.push('wordbook_archived')
  if (!release.titleEn?.trim()) reasons.push('wordbook_title_en_missing')
  if (!release.coverPresetKey) reasons.push('wordbook_cover_missing')
  else if (!wordbookCoverPresetKeySchema.safeParse(release.coverPresetKey).success)
    reasons.push('wordbook_cover_invalid')
  if (items.length === 0) reasons.push('release_empty')
  const revisionIds = items.map((item) => item.revisionId)
  const [memberships, revisions, review] = await Promise.all([
    items.length === 0
      ? []
      : handle
          .select({ wordId: wordbookWords.wordId, archivedAt: wordbookWords.archivedAt })
          .from(wordbookWords)
          .where(
            and(
              eq(wordbookWords.wordbookId, release.wordbookId),
              inArray(
                wordbookWords.wordId,
                items.map((item) => item.wordId),
              ),
            ),
          ),
    revisionIds.length === 0
      ? []
      : handle
          .select({
            id: wordRevisions.id,
            wordId: wordRevisions.wordId,
            status: wordRevisions.status,
            revisionNumber: wordRevisions.revisionNumber,
            archivedAt: words.archivedAt,
          })
          .from(wordRevisions)
          .innerJoin(words, eq(words.id, wordRevisions.wordId))
          .where(
            and(
              inArray(
                wordRevisions.wordId,
                items.map((item) => item.wordId),
              ),
              eq(wordRevisions.purposeId, release.purposeId),
              eq(wordRevisions.themeId, release.themeId),
            ),
          )
          .orderBy(desc(wordRevisions.revisionNumber)),
    loadReviewReadiness(revisionIds, handle),
  ])
  const audio =
    release.status === 'draft'
      ? await loadTtsDeliveryReadiness(revisionIds, handle, storage, { forRelease: true })
      : new Map()
  const memberByWord = new Map(memberships.map((item) => [item.wordId, item]))
  const latestByWord = new Map<string, (typeof revisions)[number]>()
  for (const revision of revisions) {
    if (!latestByWord.has(revision.wordId)) latestByWord.set(revision.wordId, revision)
  }
  const currentByWord = new Map(currentItems.map((item) => [item.wordId, item]))
  const itemResults: ReleaseReadiness['items'] = []
  for (const item of items) {
    const itemReasons: ReleaseReadinessReasonCode[] = []
    const member = memberByWord.get(item.wordId)
    const latest = latestByWord.get(item.wordId)
    const current = currentByWord.get(item.wordId)
    // Copied unchanged from the active release while the latest revision awaits review (ADR 0112).
    const kept =
      release.status === 'draft' &&
      Boolean(item.frozenAt) &&
      current?.revisionId === item.revisionId &&
      current.snapshotHash === item.snapshotHash
    if (!member || member.archivedAt) itemReasons.push('member_inactive')
    if (latest?.archivedAt) itemReasons.push('word_archived')
    if (!kept && (!latest || latest.id !== item.revisionId)) itemReasons.push('revision_not_latest')
    if (!kept && latest?.status !== 'approved') itemReasons.push('revision_not_approved')
    if (!kept && !review.get(item.revisionId)?.ready) itemReasons.push('review_not_ready')
    if (release.status === 'draft' && !kept) {
      const delivery = audio.get(item.revisionId)
      if (delivery) itemReasons.push(...releaseAudioBlockingReasons(delivery))
    }
    const content = await loadRevisionContentPackage(item.revisionId, handle)
    if (environment === 'production' && content) {
      const providerCallIds = content.packageValue.generationMetadata.providerCallIds
      const [mockCall] = providerCallIds.length
        ? await handle
            .select({ id: generationProviderCalls.id })
            .from(generationProviderCalls)
            .where(
              and(
                inArray(generationProviderCalls.id, providerCallIds),
                eq(generationProviderCalls.provider, 'mock'),
              ),
            )
            .limit(1)
        : []
      if (mockCall) itemReasons.push('mock_content_in_production')
    }
    if (item.snapshot) {
      const snapshot = releaseContentSnapshotSchema.safeParse(item.snapshot)
      if (
        !snapshot.success ||
        item.snapshotSchemaVersion !== snapshot.data.schemaVersion ||
        !item.frozenAt ||
        !item.snapshotHash ||
        (snapshot.success && stableGenerationHash(snapshot.data) !== item.snapshotHash) ||
        (snapshot.success && snapshot.data.word.wordId !== item.wordId) ||
        (snapshot.success && snapshot.data.revision.revisionId !== item.revisionId)
      ) {
        itemReasons.push('snapshot_invalid')
      }
    } else {
      try {
        const delivery = audio.get(item.revisionId)
        if (!delivery) throw new TypeError('音频交付状态缺失')
        await buildReleaseContentSnapshotV3(
          item.revisionId,
          delivery,
          { purposeId: release.purposeId, themeId: release.themeId },
          handle,
        )
      } catch {
        itemReasons.push('snapshot_invalid')
      }
    }
    itemResults.push({ ...item, reasons: [...new Set(itemReasons)] })
  }
  const involvedRevisionIds = [
    ...new Set([...currentItems, ...items].map((item) => item.revisionId)),
  ]
  const involved = involvedRevisionIds.length
    ? await handle
        .select({
          revisionId: wordRevisions.id,
          revisionNumber: wordRevisions.revisionNumber,
          wordId: words.id,
          lemma: words.lemma,
        })
        .from(wordRevisions)
        .innerJoin(words, eq(words.id, wordRevisions.wordId))
        .where(inArray(wordRevisions.id, involvedRevisionIds))
    : []
  return {
    ready: reasons.length === 0 && itemResults.every((item) => item.reasons.length === 0),
    releaseId: release.id,
    expectedActiveReleaseId: activeId,
    reasons: [...new Set(reasons)],
    items: itemResults,
    diff: diffReleaseItems(currentItems, items),
    publicCount: currentItems.length,
    labels: Object.fromEntries(involved.map((row) => [row.wordId, row.lemma])),
    revisionNumbers: Object.fromEntries(
      involved.map((row) => [row.revisionId, row.revisionNumber]),
    ),
    ttsDeliveryByRevision: audio,
  }
}

/**
 * The starting point for a new release of one wordbook: the whole current public release with
 * each member's status, the wordbook members that could join, and the four counts publishers
 * compare (planned, approved, public, candidate). Reads every member, not a paged view.
 */
export async function getReleaseDraftBaseline(
  wordbookId: string,
  actor: ContentActor,
): Promise<ReleaseBaseline> {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看发布', 'INSUFFICIENT_PERMISSION')
  }
  const parsedId = z.uuid().safeParse(wordbookId)
  if (!parsedId.success) throw new ContentServiceError('词本标识不正确', 'VALIDATION_FAILED')
  return loadReleaseBaseline(parsedId.data, getServerEnvironment().APP_ENV, db)
}

async function loadReleaseBaseline(
  wordbookId: string,
  environment: ReturnType<typeof getServerEnvironment>['APP_ENV'],
  handle: DbHandle,
): Promise<ReleaseBaseline> {
  const [wordbook] = await handle
    .select({ themeId: wordbooks.themeId, purposeId: wordbooks.purposeId })
    .from(wordbooks)
    .where(eq(wordbooks.id, wordbookId))
    .limit(1)
  if (!wordbook) throw new ContentServiceError('词本不存在', 'NOT_FOUND')
  const [active] = await handle
    .select({ id: wordbookReleases.id })
    .from(wordbookReleases)
    .where(
      and(
        eq(wordbookReleases.wordbookId, wordbookId),
        eq(wordbookReleases.environment, environment),
        eq(wordbookReleases.status, 'active'),
      ),
    )
    .limit(1)
  const [publicItems, members] = await Promise.all([
    active
      ? handle
          .select({
            wordId: wordbookReleaseItems.wordId,
            lemma: words.lemma,
            position: wordbookReleaseItems.position,
            revisionId: wordbookReleaseItems.wordRevisionId,
            revisionNumber: wordRevisions.revisionNumber,
          })
          .from(wordbookReleaseItems)
          .innerJoin(words, eq(words.id, wordbookReleaseItems.wordId))
          .innerJoin(wordRevisions, eq(wordRevisions.id, wordbookReleaseItems.wordRevisionId))
          .where(eq(wordbookReleaseItems.releaseId, active.id))
          .orderBy(asc(wordbookReleaseItems.position))
      : [],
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
  const wordIds = [...new Set([...publicItems, ...members].map((item) => item.wordId))]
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
    { revisionId: string; revisionNumber: number; approved: boolean; wordArchived: boolean }
  >()
  for (const revision of revisions) {
    if (latestByWord.has(revision.wordId)) continue
    latestByWord.set(revision.wordId, {
      revisionId: revision.revisionId,
      revisionNumber: revision.revisionNumber,
      approved: revision.status === 'approved',
      wordArchived: Boolean(revision.wordArchivedAt),
    })
  }
  return classifyReleaseBaseline({
    activeReleaseId: active?.id ?? null,
    publicItems,
    members: members.map((member) => ({
      wordId: member.wordId,
      lemma: member.lemma,
      position: member.position,
      active: !member.archivedAt,
    })),
    latestByWord,
  })
}

export async function getReleaseReadiness(
  releaseId: string,
  actor: ContentActor,
  storage?: ObjectStorageProvider,
) {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看发布', 'INSUFFICIENT_PERMISSION')
  }
  const { ttsDeliveryByRevision: _ttsDeliveryByRevision, ...readiness } =
    await loadReleaseReadiness(releaseId, getServerEnvironment().APP_ENV, db, storage)
  return readiness
}

export async function activateWordbookRelease(rawInput: unknown, actor: ContentActor) {
  assertPublishPermission(actor)
  const parsed = activationSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError(parsed.error)
  const environment = getServerEnvironment().APP_ENV
  return db.transaction((tx) => activateReleaseInTransaction(tx, parsed.data, actor, environment))
}

/** Activates inside a caller-owned transaction; a failed check leaves nothing behind. */
export async function activateReleaseInTransaction(
  tx: DbTransaction,
  input: z.infer<typeof activationSchema>,
  actor: ContentActor,
  environment: ReturnType<typeof getServerEnvironment>['APP_ENV'],
  storage?: ObjectStorageProvider,
) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`release-activation-command:${input.idempotencyKey}`}, 0))`,
  )
  const [priorCommand] = await tx
    .select()
    .from(releaseActivationCommands)
    .where(eq(releaseActivationCommands.idempotencyKey, input.idempotencyKey))
    .limit(1)
  if (priorCommand) {
    if (
      priorCommand.releaseId !== input.releaseId ||
      priorCommand.expectedActiveReleaseId !== input.expectedActiveReleaseId
    ) {
      throw new ContentServiceError('幂等键已用于其他发布命令', 'CONFLICT')
    }
    return { releaseId: priorCommand.resultingActiveReleaseId, idempotent: true }
  }
  const [releaseIdentity] = await tx
    .select({ wordbookId: wordbookReleases.wordbookId })
    .from(wordbookReleases)
    .where(
      and(eq(wordbookReleases.id, input.releaseId), eq(wordbookReleases.environment, environment)),
    )
  if (!releaseIdentity) throw new ContentServiceError('Release 不存在', 'NOT_FOUND')
  await lockReleaseScope(tx, releaseIdentity.wordbookId, environment)
  const [release] = await tx
    .select()
    .from(wordbookReleases)
    .where(
      and(eq(wordbookReleases.id, input.releaseId), eq(wordbookReleases.environment, environment)),
    )
    .for('update')
  if (!release) throw new ContentServiceError('Release 不存在', 'NOT_FOUND')
  if (release.status !== 'draft' && release.status !== 'inactive') {
    throw new ContentServiceError('只有 Draft 或 Inactive Release 可以激活', 'INVALID_STATE')
  }
  if (release.status === 'draft') {
    const releaseItems = await tx
      .select({ revisionId: wordbookReleaseItems.wordRevisionId })
      .from(wordbookReleaseItems)
      .where(eq(wordbookReleaseItems.releaseId, release.id))
      .for('update')
    const revisionIds = releaseItems.map((item) => item.revisionId)
    if (revisionIds.length > 0) {
      await tx
        .select({ id: wordRevisions.id })
        .from(wordRevisions)
        .where(inArray(wordRevisions.id, revisionIds))
        .for('update')
    }
  }
  const [ownerBook] = await tx
    .select({ themeId: wordbooks.themeId, purposeId: wordbooks.purposeId })
    .from(wordbooks)
    .where(eq(wordbooks.id, release.wordbookId))
  if (!ownerBook) throw new ContentServiceError('词本不存在', 'NOT_FOUND')
  await lockThemeForExistingContent(ownerBook.themeId, actor, tx)
  const readiness = await loadReleaseReadiness(release.id, environment, tx, storage)
  if (readiness.expectedActiveReleaseId !== input.expectedActiveReleaseId) {
    throw new ContentServiceError('当前 Active Release 已变化，请刷新后重试', 'CONFLICT')
  }
  // Replacing the public release must never shrink it silently (ADR 0051).
  const removal = releaseRemovalConfirmation(readiness.diff.removed, input.confirmedRemovedWordIds)
  if (removal === 'missing') {
    throw new ContentServiceError(
      `此版本会从当前公开版移除 ${readiness.diff.removed.length} 个词条，请确认后再发布`,
      'VALIDATION_FAILED',
      { removedWordIds: readiness.diff.removed },
    )
  }
  if (removal === 'mismatch') {
    throw new ContentServiceError('拟移除的词条已变化，请刷新后重新确认', 'CONFLICT', {
      removedWordIds: readiness.diff.removed,
    })
  }
  if (!readiness.ready) {
    throw new ContentServiceError('Release 尚未满足激活条件', 'INVALID_STATE', {
      release: readiness.reasons,
      ...Object.fromEntries(
        readiness.items
          .filter((item) => item.reasons.length > 0)
          .map((item) => [item.wordId, item.reasons]),
      ),
    })
  }
  if (release.status === 'draft') {
    const items = await tx
      .select()
      .from(wordbookReleaseItems)
      .where(eq(wordbookReleaseItems.releaseId, release.id))
      .orderBy(asc(wordbookReleaseItems.position))
      .for('update')
    const now = new Date()
    for (const item of items) {
      // Items kept from the active release arrive with their frozen snapshot.
      if (item.frozenAt) continue
      const delivery = readiness.ttsDeliveryByRevision.get(item.wordRevisionId)
      if (!delivery) throw new TypeError('音频交付状态缺失')
      const frozen = await buildReleaseContentSnapshotV3(
        item.wordRevisionId,
        delivery,
        { purposeId: ownerBook.purposeId, themeId: ownerBook.themeId },
        tx,
      )
      await tx
        .update(wordbookReleaseItems)
        .set({
          snapshotSchemaVersion: frozen.snapshot.schemaVersion,
          snapshotHash: frozen.snapshotHash,
          contentSnapshot: frozen.snapshot,
          frozenAt: now,
        })
        .where(and(eq(wordbookReleaseItems.id, item.id), isNull(wordbookReleaseItems.frozenAt)))
    }
  }
  const now = new Date()
  if (readiness.expectedActiveReleaseId) {
    await tx
      .update(wordbookReleases)
      .set({ status: 'inactive', deactivatedAt: now, updatedAt: now })
      .where(
        and(
          eq(wordbookReleases.id, readiness.expectedActiveReleaseId),
          eq(wordbookReleases.status, 'active'),
        ),
      )
  }
  const updated = await tx
    .update(wordbookReleases)
    .set({
      status: 'active',
      releaseNotes: release.releaseNotes ?? input.releaseNotes,
      activatedAt: release.activatedAt ?? now,
      deactivatedAt: null,
      activatedByAdminUserId: actor.adminUserId,
      updatedAt: now,
    })
    .where(eq(wordbookReleases.id, release.id))
    .returning({ id: wordbookReleases.id })
  if (updated.length !== 1) throw new ContentServiceError('Release 状态已变化', 'CONFLICT')
  await releaseActivationParticipant(
    {
      wordbookId: release.wordbookId,
      previousReleaseId: readiness.expectedActiveReleaseId,
      releaseId: release.id,
      revisionChanges: readiness.diff.revisionChanged,
      activatedAt: now,
    },
    tx,
  )
  await tx.insert(releaseActivationCommands).values({
    idempotencyKey: input.idempotencyKey,
    releaseId: release.id,
    expectedActiveReleaseId: input.expectedActiveReleaseId,
    resultingActiveReleaseId: release.id,
    requestedByAdminUserId: actor.adminUserId,
  })
  await appendAuditLog(
    actor,
    {
      action:
        release.status === 'inactive'
          ? 'wordbook_release.rolled_back'
          : 'wordbook_release.activated',
      targetType: 'wordbook_release',
      targetId: release.id,
      metadata: {
        wordbookId: release.wordbookId,
        previousActiveReleaseId: readiness.expectedActiveReleaseId,
        releaseNotes: input.releaseNotes,
        publicCountBefore: readiness.publicCount,
        publicCountAfter: readiness.items.length,
        removedWordIds: readiness.diff.removed,
        addedWordCount: readiness.diff.added.length,
        revisionChangedCount: readiness.diff.revisionChanged.length,
      },
    },
    tx,
  )
  return { releaseId: release.id, idempotent: false }
}

export async function discardWordbookReleaseDraft(rawInput: unknown, actor: ContentActor) {
  assertDraftPermission(actor)
  const parsed = discardSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError(parsed.error)
  const environment = getServerEnvironment().APP_ENV
  return db.transaction(async (tx) => {
    const [releaseIdentity] = await tx
      .select({ wordbookId: wordbookReleases.wordbookId })
      .from(wordbookReleases)
      .where(
        and(
          eq(wordbookReleases.id, parsed.data.releaseId),
          eq(wordbookReleases.environment, environment),
        ),
      )
    if (!releaseIdentity) throw new ContentServiceError('发布草稿不存在', 'NOT_FOUND')
    await lockReleaseScope(tx, releaseIdentity.wordbookId, environment)
    const [release] = await tx
      .select()
      .from(wordbookReleases)
      .where(
        and(
          eq(wordbookReleases.id, parsed.data.releaseId),
          eq(wordbookReleases.environment, environment),
        ),
      )
      .for('update')
    if (!release) throw new ContentServiceError('发布草稿不存在', 'NOT_FOUND')
    if (release.status !== 'draft' || release.discardedAt) {
      throw new ContentServiceError('只有 Open Draft 可以废弃', 'INVALID_STATE')
    }
    await tx
      .update(wordbookReleases)
      .set({ discardedAt: new Date(), discardReason: parsed.data.reason, updatedAt: new Date() })
      .where(eq(wordbookReleases.id, release.id))
    await appendAuditLog(
      actor,
      {
        action: 'wordbook_release.discarded',
        targetType: 'wordbook_release',
        targetId: release.id,
        metadata: { wordbookId: release.wordbookId, reason: parsed.data.reason },
      },
      tx,
    )
    return { releaseId: release.id }
  })
}

export type ReleaseRevocationParticipant = (
  input: { releaseId: string; wordbookId: string; revokedAt: Date },
  tx: DbTransaction,
) => Promise<void>

export type ReleaseActivationParticipant = (
  input: {
    wordbookId: string
    previousReleaseId: string | null
    releaseId: string
    revisionChanges: readonly { wordId: string; from: string; to: string }[]
    activatedAt: Date
  },
  tx: DbTransaction,
) => Promise<void>

const noopReleaseRevocationParticipant: ReleaseRevocationParticipant = async () => {}
let releaseRevocationParticipant: ReleaseRevocationParticipant = noopReleaseRevocationParticipant
const noopReleaseActivationParticipant: ReleaseActivationParticipant = async () => {}
let releaseActivationParticipant: ReleaseActivationParticipant = noopReleaseActivationParticipant

export function registerReleaseActivationParticipant(
  participant: ReleaseActivationParticipant,
): void {
  releaseActivationParticipant = participant
}

export function resetReleaseActivationParticipant(): void {
  releaseActivationParticipant = noopReleaseActivationParticipant
}

export function registerReleaseRevocationParticipant(
  participant: ReleaseRevocationParticipant,
): void {
  releaseRevocationParticipant = participant
}

export function resetReleaseRevocationParticipant(): void {
  releaseRevocationParticipant = noopReleaseRevocationParticipant
}

export async function revokeActiveWordbookRelease(rawInput: unknown, actor: ContentActor) {
  if (actor.role !== 'admin') {
    throw new ContentServiceError('只有管理员可以紧急吊销发布', 'INSUFFICIENT_PERMISSION')
  }
  const parsed = revokeSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError(parsed.error)
  const environment = getServerEnvironment().APP_ENV
  return db.transaction(async (tx) => {
    const [releaseIdentity] = await tx
      .select({ wordbookId: wordbookReleases.wordbookId })
      .from(wordbookReleases)
      .where(
        and(
          eq(wordbookReleases.id, parsed.data.releaseId),
          eq(wordbookReleases.environment, environment),
        ),
      )
    if (!releaseIdentity) throw new ContentServiceError('Active Release 不存在', 'NOT_FOUND')
    await lockReleaseScope(tx, releaseIdentity.wordbookId, environment)
    const [release] = await tx
      .select({
        id: wordbookReleases.id,
        wordbookId: wordbookReleases.wordbookId,
        status: wordbookReleases.status,
        wordbookName: wordbooks.name,
      })
      .from(wordbookReleases)
      .innerJoin(wordbooks, eq(wordbooks.id, wordbookReleases.wordbookId))
      .where(
        and(
          eq(wordbookReleases.id, parsed.data.releaseId),
          eq(wordbookReleases.environment, environment),
        ),
      )
      .for('update')
    if (!release) throw new ContentServiceError('Active Release 不存在', 'NOT_FOUND')
    if (release.status !== 'active') {
      throw new ContentServiceError('只能吊销当前 Active Release', 'INVALID_STATE')
    }
    if (parsed.data.confirmedWordbookName !== release.wordbookName) {
      throw new ContentServiceError('词本名称复核不一致', 'VALIDATION_FAILED')
    }
    const revokedAt = new Date()
    await tx.insert(releaseRevocations).values({
      releaseId: release.id,
      reasonCategory: parsed.data.reasonCategory,
      explanation: parsed.data.explanation,
      confirmedWordbookName: parsed.data.confirmedWordbookName,
      revokedByAdminUserId: actor.adminUserId,
      revokedAt,
    })
    await tx
      .update(wordbookReleases)
      .set({ status: 'inactive', deactivatedAt: revokedAt, updatedAt: revokedAt })
      .where(and(eq(wordbookReleases.id, release.id), eq(wordbookReleases.status, 'active')))
    await releaseRevocationParticipant(
      { releaseId: release.id, wordbookId: release.wordbookId, revokedAt },
      tx,
    )
    await appendAuditLog(
      actor,
      {
        action: 'wordbook_release.revoked',
        targetType: 'wordbook_release',
        targetId: release.id,
        metadata: {
          wordbookId: release.wordbookId,
          reasonCategory: parsed.data.reasonCategory,
        },
      },
      tx,
    )
    return { releaseId: release.id, revokedAt }
  })
}
