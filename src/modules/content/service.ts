import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  not,
  notExists,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import { alias, type PgColumn } from 'drizzle-orm/pg-core'
import { z } from 'zod'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import {
  adminUsers,
  approvedGenerationSchemes,
  contentQualityReports,
  contentSources,
  contentThemes,
  generatedContentPackages,
  generationBatchPurposes,
  generationRuns,
  learningPurposes,
  questionRevisions,
  ttsJobItems,
  ttsJobs,
  wordbookReleaseItems,
  wordbookReleases,
  wordbooks,
  wordbookWords,
  wordPronunciationBindings,
  wordRevisions,
  words,
} from '@/db/schema'
import { appendAuditLog, type DbHandle, type DbTransaction } from '@/modules/audit/service'
import { type AdminRole, hasAdminPermission } from '@/modules/auth/roles'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import type { TtsAudioSlot } from '@/modules/content/generation/tts-capabilities'
import type { PriorityFilter, PriorityRange } from '@/modules/content/learning-priority/domain'
import { priorityWordCondition } from '@/modules/content/learning-priority/service'
import { QUALITY_RULESET_VERSION, type QualityGrade } from '@/modules/content/quality/contracts'
import {
  type ContentQualityBadge,
  loadRevisionQuality,
  toQualityBadge,
} from '@/modules/content/quality/report-service'
import { memberAudioSlots } from '@/modules/content/release/publish-plan'
import { loadReviewReadiness, type ReviewReadiness } from '@/modules/content/review-readiness'
import { cloneLatestApprovedWordRevision } from '@/modules/content/revision-content-service'
import { type RevisionStatus, transitionRevisionStatus } from '@/modules/content/revision-state'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import { lockThemeForExistingContent } from '@/modules/content/theme-service'
import { loadTtsDeliveryOverview } from '@/modules/content/tts/delivery-readiness'
import { escapeLike, MAX_LEMMA_LENGTH, normalizeLemma } from '@/modules/content/word-rules'
import { wordSearchCondition } from '@/modules/content/word-search'
import {
  type ContentLineReportSummary,
  loadOpenReportSummaries,
  openReportWordCondition,
} from '@/modules/question-reports/admin-service'

export {
  createManualWordRevision,
  getRevisionEditableContent,
  updateDraftRevisionContent,
  updateDraftRevisionSection,
} from '@/modules/content/revision-content-service'
export {
  type ContentActor,
  type ContentErrorCode,
  ContentServiceError,
} from '@/modules/content/service-contracts'

// ---------------------------------------------------------------------------
// 错误与权限
// ---------------------------------------------------------------------------

type ContentPermission = 'read' | 'create' | 'update' | 'submit_review' | 'approve'

function assertContentPermission(
  role: AdminRole,
  permission: ContentPermission,
  actionLabel: string,
): void {
  if (!hasAdminPermission(role, { content: [permission] })) {
    throw new ContentServiceError(`当前角色无权${actionLabel}`, 'INSUFFICIENT_PERMISSION')
  }
}

// ---------------------------------------------------------------------------
// 分页与通用类型
// ---------------------------------------------------------------------------

const DEFAULT_PAGE_SIZE = 20
const MAX_PAGE_SIZE = 100

export type Page<T> = {
  items: T[]
  total: number
  page: number
  pageSize: number
}

function normalizePage(input: { page?: number; pageSize?: number }): {
  page: number
  pageSize: number
  offset: number
} {
  const pageSize = Math.min(
    Math.max(Math.trunc(input.pageSize ?? DEFAULT_PAGE_SIZE), 1),
    MAX_PAGE_SIZE,
  )
  const page = Math.max(Math.trunc(input.page ?? 1), 1)
  return { page, pageSize, offset: (page - 1) * pageSize }
}

export type ArchivedFilter = 'active' | 'archived' | 'all'

function archivedCondition(column: PgColumn, filter: ArchivedFilter | undefined) {
  if (filter === 'archived') return isNotNull(column)
  if (filter === 'all') return undefined
  return isNull(column)
}

function validationFailed(error: z.ZodError): ContentServiceError {
  const fieldErrors = z.flattenError(error).fieldErrors as Record<string, string[]>
  return new ContentServiceError('请检查表单输入', 'VALIDATION_FAILED', fieldErrors)
}

function isUniqueViolation(error: unknown): boolean {
  const candidate = error as { code?: unknown; cause?: { code?: unknown } }
  return candidate?.code === '23505' || candidate?.cause?.code === '23505'
}

// ---------------------------------------------------------------------------
// 内容来源
// ---------------------------------------------------------------------------

export const contentSourceKinds = ['manual', 'licensed', 'public_domain'] as const
export type ContentSourceKind = (typeof contentSourceKinds)[number]

const sourceInputSchema = z.object({
  name: z.string().trim().min(1, '请输入来源名称').max(80, '来源名称不能超过 80 个字符'),
  kind: z.enum(contentSourceKinds, { error: '请选择来源类型' }),
  referenceUrl: z
    .union([z.literal(''), z.url('请输入有效 URL').max(500, 'URL 不能超过 500 个字符')])
    .optional(),
  licenseNote: z.string().trim().min(1, '请输入许可说明').max(500, '许可说明不能超过 500 个字符'),
})

export type ContentSourceInput = z.infer<typeof sourceInputSchema>

export type ContentSourceListItem = {
  id: string
  name: string
  kind: ContentSourceKind
  referenceUrl: string | null
  licenseNote: string
  archivedAt: Date | null
  createdAt: Date
}

export async function listContentSources(
  input: {
    query?: string
    kind?: ContentSourceKind
    archived?: ArchivedFilter
    page?: number
    pageSize?: number
  },
  actor: ContentActor,
): Promise<Page<ContentSourceListItem>> {
  assertContentPermission(actor.role, 'read', '查看内容来源')
  const { page, pageSize, offset } = normalizePage(input)
  const query = input.query?.trim()

  const conditions = [
    query ? ilike(contentSources.name, `%${escapeLike(query)}%`) : undefined,
    input.kind ? eq(contentSources.kind, input.kind) : undefined,
    archivedCondition(contentSources.archivedAt, input.archived),
  ]

  const [rows, totalRow] = await Promise.all([
    db
      .select()
      .from(contentSources)
      .where(and(...conditions))
      .orderBy(desc(contentSources.updatedAt))
      .limit(pageSize)
      .offset(offset),
    db
      .select({ total: count() })
      .from(contentSources)
      .where(and(...conditions)),
  ])

  return {
    items: rows.map((row) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      referenceUrl: row.referenceUrl,
      licenseNote: row.licenseNote,
      archivedAt: row.archivedAt,
      createdAt: row.createdAt,
    })),
    total: totalRow[0]?.total ?? 0,
    page,
    pageSize,
  }
}

export type ContentSourceOption = { id: string; name: string }

/** Querying historical words must also offer archived sources, without the creation limit. */
export async function listContentSourceFilterOptions(actor: ContentActor) {
  assertContentPermission(actor.role, 'read', '查看内容来源')
  const rows = await db
    .select({
      id: contentSources.id,
      name: contentSources.name,
      archivedAt: contentSources.archivedAt,
    })
    .from(contentSources)
    .orderBy(asc(contentSources.name), asc(contentSources.id))
  return rows.map(({ id, name, archivedAt }) => ({ id, name, archived: Boolean(archivedAt) }))
}

export async function listActiveContentSourceOptions(
  actor: ContentActor,
): Promise<ContentSourceOption[]> {
  assertContentPermission(actor.role, 'read', '查看内容来源')
  const rows = await db
    .select({ id: contentSources.id, name: contentSources.name })
    .from(contentSources)
    .where(
      and(isNull(contentSources.archivedAt), sql`length(trim(${contentSources.licenseNote})) > 0`),
    )
    .orderBy(asc(contentSources.name))
  return rows
}

export async function getContentSource(
  id: string,
  actor: ContentActor,
): Promise<ContentSourceListItem | null> {
  assertContentPermission(actor.role, 'read', '查看内容来源')
  const [row] = await db.select().from(contentSources).where(eq(contentSources.id, id))
  if (!row) return null
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    referenceUrl: row.referenceUrl,
    licenseNote: row.licenseNote,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
  }
}

export async function createContentSource(
  rawInput: unknown,
  actor: ContentActor,
): Promise<{ sourceId: string }> {
  assertContentPermission(actor.role, 'create', '创建内容来源')
  const parsed = sourceInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailed(parsed.error)
  const input = parsed.data

  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(contentSources)
        .values({
          name: input.name,
          kind: input.kind,
          referenceUrl: input.referenceUrl || null,
          licenseNote: input.licenseNote,
          createdByAdminUserId: actor.adminUserId,
        })
        .returning({ id: contentSources.id })
      if (!row) throw new ContentServiceError('创建内容来源失败', 'INVALID_STATE')
      await appendAuditLog(
        actor,
        { action: 'content_source.created', targetType: 'content_source', targetId: row.id },
        tx,
      )
      return { sourceId: row.id }
    })
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ContentServiceError('来源名称已存在', 'CONFLICT', {
        name: ['来源名称已存在'],
      })
    }
    throw error
  }
}

export async function updateContentSource(
  id: string,
  rawInput: unknown,
  actor: ContentActor,
): Promise<void> {
  assertContentPermission(actor.role, 'update', '编辑内容来源')
  const parsed = sourceInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailed(parsed.error)
  const input = parsed.data

  const existing = await getContentSource(id, actor)
  if (!existing) throw new ContentServiceError('内容来源不存在', 'NOT_FOUND')

  try {
    return await db.transaction(async (tx) => {
      await tx
        .update(contentSources)
        .set({
          name: input.name,
          kind: input.kind,
          referenceUrl: input.referenceUrl || null,
          licenseNote: input.licenseNote,
          updatedAt: new Date(),
        })
        .where(eq(contentSources.id, id))
      await appendAuditLog(
        actor,
        { action: 'content_source.updated', targetType: 'content_source', targetId: id },
        tx,
      )
    })
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ContentServiceError('来源名称已存在', 'CONFLICT', {
        name: ['来源名称已存在'],
      })
    }
    throw error
  }
}

export async function setContentSourceArchived(
  id: string,
  archived: boolean,
  actor: ContentActor,
): Promise<void> {
  assertContentPermission(actor.role, 'update', archived ? '归档内容来源' : '恢复内容来源')

  const existing = await getContentSource(id, actor)
  if (!existing) throw new ContentServiceError('内容来源不存在', 'NOT_FOUND')

  await db.transaction(async (tx) => {
    await tx
      .update(contentSources)
      .set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() })
      .where(eq(contentSources.id, id))
    await appendAuditLog(
      actor,
      {
        action: archived ? 'content_source.archived' : 'content_source.restored',
        targetType: 'content_source',
        targetId: id,
      },
      tx,
    )
  })
}

// ---------------------------------------------------------------------------
// 词条
// ---------------------------------------------------------------------------

const wordInputSchema = z.object({
  lemma: z
    .string()
    .trim()
    .min(1, '请输入单词')
    .max(MAX_LEMMA_LENGTH, `单词不能超过 ${MAX_LEMMA_LENGTH} 个字符`),
})

export type WordInput = z.infer<typeof wordInputSchema>

export type BaseWordListItem = {
  id: string
  lemma: string
  registrationMethod: 'manual' | 'agent'
  archivedAt: Date | null
  createdByName: string
  createdAt: Date
}

/**
 * Base Word registry; content revisions and production state are loaded separately. A purpose
 * (and optionally a theme) narrows the list to wordbook members of that range (ADR 0096).
 */
export async function listBaseWords(
  input: {
    query?: string
    archived?: ArchivedFilter
    priorityRange?: PriorityRange
    priority?: PriorityFilter
    /** Inclusive start and exclusive end of the registration time range. */
    createdFrom?: Date
    createdBefore?: Date
    page?: number
    pageSize?: number
  },
  actor: ContentActor,
): Promise<Page<BaseWordListItem>> {
  assertContentPermission(actor.role, 'read', '查看词条')
  const { page, pageSize, offset } = normalizePage(input)
  const conditions = [
    wordSearchCondition(input.query),
    archivedCondition(words.archivedAt, input.archived),
    priorityWordCondition(
      input.priorityRange ?? { purposeId: null, themeId: null },
      input.priority ?? 'all',
    ),
    input.createdFrom ? gte(words.createdAt, input.createdFrom) : undefined,
    input.createdBefore ? lt(words.createdAt, input.createdBefore) : undefined,
  ]

  const [items, totalRow] = await Promise.all([
    db
      .select({
        id: words.id,
        lemma: words.lemma,
        registrationMethod: words.registrationMethod,
        archivedAt: words.archivedAt,
        createdByName: adminUsers.name,
        createdAt: words.createdAt,
      })
      .from(words)
      .innerJoin(adminUsers, eq(words.createdByAdminUserId, adminUsers.id))
      .where(and(...conditions))
      .orderBy(desc(words.createdAt), desc(words.id))
      .limit(pageSize)
      .offset(offset),
    db
      .select({ total: count() })
      .from(words)
      .where(and(...conditions)),
  ])

  return { items, total: totalRow[0]?.total ?? 0, page, pageSize }
}

export type WordListTtsStatus =
  | 'unconfigured'
  | 'missing'
  | 'stale'
  | 'pending'
  | 'running'
  | 'failed'
  | 'succeeded'

/** Latest content for one exact learning-purpose/theme scope. */
export type WordPurposeContent = {
  purposeId: string
  purposeName: string
  themeId: string
  themeName: string
  revisionNumber: number
  revisionId: string
  revisionCreatedAt: Date
  status: RevisionStatus
  hasContent: boolean
  ttsStatus: WordListTtsStatus
  /** Kinds of audio this content has, in the accent each needs; any of them can be replaced. */
  audioSlots: TtsAudioSlot[]
  latestTtsJobId: string | null
  /** Quality grade of the current content; null until graded (ADR 0092). */
  quality: ContentQualityBadge | null
  /** Open learner reports in this content line, across its Revisions (ADR 0094). */
  openReports: ContentLineReportSummary
}

export type WordListItem = {
  id: string
  lemma: string
  latestRevisionId: string | null
  latestRevisionStatus: RevisionStatus | null
  latestRevisionHasContent: boolean
  latestRevisionTtsStatus: WordListTtsStatus
  latestRevisionQuestionCount: number
  /** Latest content for each purpose/theme within the current filters. */
  purposes: WordPurposeContent[]
  /** Latest drafts with content that can be submitted for review: the selected purpose's, or every purpose's. */
  submittableRevisionIds: string[]
  archivedAt: Date | null
  createdAt: Date
  updatedAt: Date
}

/** `none` matches words without any revision, or without one for the selected purpose. */
export type WordContentStatusFilter = RevisionStatus | 'none'

const newerRevisions = alias(wordRevisions, 'newer_word_revisions')

/** Content management "内容质量等级" filter values, matching the task center's `runGrade`. */
export type WordQualityGradeFilter = QualityGrade | 'low' | 'unrated'
export const wordQualityGradeFilters: readonly WordQualityGradeFilter[] = [
  'low',
  'A',
  'B',
  'C',
  'D',
  'F',
  'unrated',
]

/** No later Revision exists in the same (word, purpose, theme) line. */
function latestInLine() {
  return notExists(
    db
      .select({ id: newerRevisions.id })
      .from(newerRevisions)
      .where(
        and(
          eq(newerRevisions.wordId, wordRevisions.wordId),
          eq(newerRevisions.purposeId, wordRevisions.purposeId),
          eq(newerRevisions.themeId, wordRevisions.themeId),
          gt(newerRevisions.revisionNumber, wordRevisions.revisionNumber),
        ),
      ),
  )
}

function matchesQualityGrade(
  filter: WordQualityGradeFilter,
  content: { hasContent: boolean; quality: ContentQualityBadge | null },
) {
  if (!content.hasContent) return false
  if (filter === 'unrated') return content.quality === null
  if (filter === 'low') return content.quality?.grade === 'D' || content.quality?.grade === 'F'
  return content.quality?.grade === filter
}

/** Words whose latest Revision with content in some scoped line has the grade (ADR 0092). */
function qualityGradeCondition(filter: WordQualityGradeFilter, input: ContentScopeFilter): SQL {
  const grade =
    filter === 'unrated'
      ? isNull(contentQualityReports.id)
      : filter === 'low'
        ? inArray(contentQualityReports.grade, ['D', 'F'])
        : eq(contentQualityReports.grade, filter)
  return exists(
    db
      .select({ id: wordRevisions.id })
      .from(wordRevisions)
      .leftJoin(
        contentQualityReports,
        and(
          eq(contentQualityReports.wordRevisionId, wordRevisions.id),
          eq(contentQualityReports.contentHash, wordRevisions.contentHash),
          eq(contentQualityReports.rulesetVersion, QUALITY_RULESET_VERSION),
        ),
      )
      .where(
        and(
          eq(wordRevisions.wordId, words.id),
          revisionScopeCondition(input),
          isNotNull(wordRevisions.contentHash),
          latestInLine(),
          grade,
        ),
      ),
  )
}

/**
 * Matches the status of each (word, purpose) latest revision, the same one the list shows: the
 * selected purpose's, or any purpose's when none is selected.
 */
function contentStatusCondition(status: WordContentStatusFilter, input: ContentScopeFilter): SQL {
  const purposeCondition = revisionScopeCondition(input)
  if (status === 'none') {
    return notExists(
      db
        .select({ id: wordRevisions.id })
        .from(wordRevisions)
        .where(and(eq(wordRevisions.wordId, words.id), purposeCondition)),
    )
  }
  return exists(
    db
      .select({ id: wordRevisions.id })
      .from(wordRevisions)
      .where(
        and(
          eq(wordRevisions.wordId, words.id),
          purposeCondition,
          eq(wordRevisions.status, status),
          latestInLine(),
        ),
      ),
  )
}

export type ContentScopeFilter = { purposeId?: string; themeId?: string }

function revisionScopeCondition(input: ContentScopeFilter) {
  return and(
    input.purposeId ? eq(wordRevisions.purposeId, input.purposeId) : undefined,
    input.themeId ? eq(wordRevisions.themeId, input.themeId) : undefined,
  )
}

/** Membership also establishes a pending scope before content or tasks exist. */
function wordScopeCondition(input: ContentScopeFilter) {
  // Every ownership filter narrows both parent words and their displayed content.
  // Membership and tasks retain pending words that do not have a revision yet.
  if (!input.purposeId && !input.themeId) return undefined
  return or(
    exists(
      db
        .select({ id: wordRevisions.id })
        .from(wordRevisions)
        .where(and(eq(wordRevisions.wordId, words.id), revisionScopeCondition(input))),
    ),
    exists(
      db
        .select({ id: wordbookWords.wordId })
        .from(wordbookWords)
        .innerJoin(wordbooks, eq(wordbooks.id, wordbookWords.wordbookId))
        .innerJoin(contentThemes, eq(contentThemes.id, wordbooks.themeId))
        .where(
          and(
            eq(wordbookWords.wordId, words.id),
            isNull(wordbookWords.archivedAt),
            isNull(wordbooks.archivedAt),
            input.purposeId ? eq(wordbooks.purposeId, input.purposeId) : undefined,
            input.themeId ? eq(contentThemes.id, input.themeId) : undefined,
          ),
        ),
    ),
    exists(
      db
        .select({ id: generationRuns.id })
        .from(generationRuns)
        .innerJoin(
          generationBatchPurposes,
          eq(generationBatchPurposes.id, generationRuns.batchPurposeId),
        )
        .innerJoin(contentThemes, eq(contentThemes.id, generationBatchPurposes.themeId))
        .where(
          and(
            eq(generationRuns.wordId, words.id),
            input.purposeId ? eq(generationBatchPurposes.purposeId, input.purposeId) : undefined,
            input.themeId ? eq(contentThemes.id, input.themeId) : undefined,
          ),
        ),
    ),
  )
}

type WordListFilters = {
  query?: string
  themeId?: string
  purposeId?: string
  archived?: ArchivedFilter
  contentStatus?: WordContentStatusFilter
  qualityGrade?: WordQualityGradeFilter
  /** Only Words with an open learner report in a scoped content line (ADR 0094). */
  openReports?: boolean
  /** Inclusive start and exclusive end of the creation time range. */
  createdFrom?: Date
  createdBefore?: Date
}

function wordListCondition(input: WordListFilters) {
  return and(
    wordSearchCondition(input.query),
    wordScopeCondition(input),
    archivedCondition(words.archivedAt, input.archived),
    input.contentStatus ? contentStatusCondition(input.contentStatus, input) : undefined,
    input.qualityGrade ? qualityGradeCondition(input.qualityGrade, input) : undefined,
    input.openReports
      ? openReportWordCondition(words.id, revisionScopeCondition(input))
      : undefined,
    input.createdFrom ? gte(words.createdAt, input.createdFrom) : undefined,
    input.createdBefore ? lt(words.createdAt, input.createdBefore) : undefined,
  )
}

function listContentLineMatches(
  input: WordListFilters,
  content: {
    hasContent: boolean
    quality: ContentQualityBadge | null
    openReports: ContentLineReportSummary
  },
) {
  return (
    (!input.qualityGrade || matchesQualityGrade(input.qualityGrade, content)) &&
    (!input.openReports || content.openReports.openCount > 0)
  )
}

function latestScopedRevisions(
  input: ContentScopeFilter,
  wordCondition: SQL | undefined,
  handle: DbHandle,
) {
  return handle
    .select({
      id: wordRevisions.id,
      wordId: wordRevisions.wordId,
      purposeId: wordRevisions.purposeId,
      purposeName: learningPurposes.name,
      themeId: wordRevisions.themeId,
      themeName: contentThemes.name,
      revisionNumber: wordRevisions.revisionNumber,
      revisionCreatedAt: wordRevisions.createdAt,
      status: wordRevisions.status,
      contentHash: wordRevisions.contentHash,
      approvedGenerationSchemeId: wordRevisions.approvedGenerationSchemeId,
      updatedAt: wordRevisions.updatedAt,
    })
    .from(wordRevisions)
    .innerJoin(learningPurposes, eq(learningPurposes.id, wordRevisions.purposeId))
    .innerJoin(contentThemes, eq(contentThemes.id, wordRevisions.themeId))
    .where(and(wordCondition, revisionScopeCondition(input), latestInLine()))
    .orderBy(desc(wordRevisions.revisionNumber))
}

/** The available rows across all pages, using the same filters and visible content lines. */
export async function listWordAudioPackageScope(
  input: WordListFilters,
  handle: DbHandle,
  selection?: { wordIds: string[]; revisionIds: string[] },
) {
  if (input.archived === 'archived') return { words: 0, revisions: [] }
  const condition = and(
    wordListCondition({ ...input, archived: 'active' }),
    selection ? inArray(words.id, selection.wordIds) : undefined,
  )
  const selectedWords = handle.select({ id: words.id }).from(words).where(condition)
  const [total, revisions] = await Promise.all([
    handle.select({ total: count() }).from(words).where(condition),
    latestScopedRevisions(
      input,
      and(
        inArray(wordRevisions.wordId, selectedWords),
        isNotNull(wordRevisions.contentHash),
        selection ? inArray(wordRevisions.id, selection.revisionIds) : undefined,
      ),
      handle,
    ),
  ])
  if (!input.openReports && !input.qualityGrade) return { words: total[0]?.total ?? 0, revisions }
  const [quality, reports] = await Promise.all([
    input.qualityGrade
      ? loadRevisionQuality(
          revisions.map(({ id }) => id),
          handle,
        )
      : new Map(),
    input.openReports
      ? loadOpenReportSummaries([...new Set(revisions.map(({ wordId }) => wordId))], handle)
      : new Map(),
  ])
  return {
    words: total[0]?.total ?? 0,
    revisions: revisions.filter((row) =>
      listContentLineMatches(input, {
        hasContent: Boolean(row.contentHash),
        quality: toQualityBadge(quality.get(row.id)),
        openReports: reports.get(`${row.wordId}:${row.purposeId}:${row.themeId}`) ?? {
          openCount: 0,
          latest: null,
        },
      }),
    ),
  }
}

/** Content and current attempts are scoped by exact purpose/theme identities. */
export async function listWords(
  input: WordListFilters & {
    page?: number
    pageSize?: number
  },
  actor: ContentActor,
): Promise<Page<WordListItem>> {
  assertContentPermission(actor.role, 'read', '查看词条')
  const { page, pageSize, offset } = normalizePage(input)

  const conditions = wordListCondition(input)

  const [rows, totalRow] = await Promise.all([
    db
      .select({ word: words })
      .from(words)
      .where(conditions)
      .orderBy(desc(words.createdAt), desc(words.id))
      .limit(pageSize)
      .offset(offset),
    db.select({ total: count() }).from(words).where(conditions),
  ])

  const wordIds = rows.map((row) => row.word.id)
  const revisionRows = wordIds.length
    ? await latestScopedRevisions(input, inArray(wordRevisions.wordId, wordIds), db)
    : []
  const purposeRevisionsByWord = new Map<string, typeof revisionRows>()
  const submittableRevisionIdsByWord = new Map<string, string[]>()
  for (const revision of revisionRows) {
    purposeRevisionsByWord.set(revision.wordId, [
      ...(purposeRevisionsByWord.get(revision.wordId) ?? []),
      revision,
    ])
    if (
      revision.status === 'draft' &&
      revision.contentHash &&
      (!input.purposeId || revision.purposeId === input.purposeId)
    ) {
      submittableRevisionIdsByWord.set(revision.wordId, [
        ...(submittableRevisionIdsByWord.get(revision.wordId) ?? []),
        revision.id,
      ])
    }
  }

  const latestRevisionByWord = new Map<string, (typeof revisionRows)[number]>()
  for (const revision of revisionRows) {
    if (input.purposeId && revision.purposeId !== input.purposeId) continue
    if (!latestRevisionByWord.has(revision.wordId)) {
      latestRevisionByWord.set(revision.wordId, revision)
    }
  }
  // The filtered latest revision is always one of the per-purpose latest revisions.
  const latestRevisionIds = [...purposeRevisionsByWord.values()].flatMap((revisions) =>
    revisions.map((revision) => revision.id),
  )
  const [questionRows, ttsItemRows, qualityByRevision, reportsByLine, audioByRevision] =
    await Promise.all([
      latestRevisionIds.length
        ? db
            .select({ wordRevisionId: questionRevisions.wordRevisionId })
            .from(questionRevisions)
            .where(inArray(questionRevisions.wordRevisionId, latestRevisionIds))
        : [],
      db
        .select({
          jobId: ttsJobs.id,
          revisionId: ttsJobItems.wordRevisionId,
          wordId: ttsJobItems.wordId,
          slot: ttsJobItems.slotInstanceKey,
          hash: ttsJobItems.sourceTextHash,
          status: ttsJobItems.status,
        })
        .from(ttsJobItems)
        .innerJoin(ttsJobs, eq(ttsJobs.id, ttsJobItems.ttsJobId))
        .where(
          or(
            and(
              inArray(ttsJobItems.wordRevisionId, latestRevisionIds),
              inArray(ttsJobItems.slotKey, ['card.reading', 'question.context']),
            ),
            inArray(ttsJobItems.wordId, wordIds),
          ),
        )
        .orderBy(desc(ttsJobItems.createdAt)),
      loadRevisionQuality(latestRevisionIds),
      loadOpenReportSummaries(wordIds),
      loadTtsDeliveryOverview(latestRevisionIds, db),
    ])
  const questionCountByRevision = new Map<string, number>()
  for (const { wordRevisionId } of questionRows) {
    questionCountByRevision.set(
      wordRevisionId,
      (questionCountByRevision.get(wordRevisionId) ?? 0) + 1,
    )
  }
  const audioItemsByTarget = new Map<string, Map<string, (typeof ttsItemRows)[number]>>()
  for (const item of ttsItemRows) {
    const target = item.wordId ?? item.revisionId
    if (!target) continue
    const slots = audioItemsByTarget.get(target) ?? new Map()
    if (!slots.has(item.slot)) slots.set(item.slot, item)
    audioItemsByTarget.set(target, slots)
  }
  function audioItemsOf(revision: (typeof revisionRows)[number]) {
    return [
      ...(audioItemsByTarget.get(revision.id)?.values() ?? []),
      ...(audioItemsByTarget.get(revision.wordId)?.values() ?? []),
    ]
  }
  function ttsStatusOf(revision: (typeof revisionRows)[number]): WordListTtsStatus {
    if (!revision.contentHash) return 'unconfigured'
    const audio = audioByRevision.get(revision.id)
    const gaps = new Map(
      audio?.items.filter(({ reason }) => reason).map((item) => [item.slotInstanceKey, item]),
    )
    const items = audioItemsOf(revision).filter(
      (item) => gaps.get(item.slot)?.sourceTextHash === item.hash,
    )
    if (items.some((item) => item.status === 'running')) return 'running'
    if (items.some((item) => item.status === 'pending')) return 'pending'
    if (audio?.reasons.includes('audio_stale')) return 'stale'
    if (items.some((item) => item.status === 'failed' || item.status === 'cancelled'))
      return 'failed'
    return audio?.ready && audio.items.length ? 'succeeded' : 'missing'
  }

  const noOpenReports: ContentLineReportSummary = { openCount: 0, latest: null }

  return {
    items: rows.map((row) => {
      const latestRevision = latestRevisionByWord.get(row.word.id)
      return {
        id: row.word.id,
        lemma: row.word.lemma,
        latestRevisionId: latestRevision?.id ?? null,
        latestRevisionStatus: latestRevision?.status ?? null,
        latestRevisionHasContent: Boolean(latestRevision?.contentHash),
        latestRevisionTtsStatus: latestRevision ? ttsStatusOf(latestRevision) : 'unconfigured',
        latestRevisionQuestionCount: latestRevision
          ? (questionCountByRevision.get(latestRevision.id) ?? 0)
          : 0,
        purposes: (purposeRevisionsByWord.get(row.word.id) ?? [])
          .map((revision) => ({
            purposeId: revision.purposeId,
            purposeName: revision.purposeName,
            themeId: revision.themeId,
            themeName: revision.themeName,
            revisionNumber: revision.revisionNumber,
            revisionId: revision.id,
            revisionCreatedAt: revision.revisionCreatedAt,
            status: revision.status,
            hasContent: Boolean(revision.contentHash),
            ttsStatus: ttsStatusOf(revision),
            audioSlots: memberAudioSlots(audioByRevision.get(revision.id)),
            latestTtsJobId: audioItemsOf(revision)[0]?.jobId ?? null,
            quality: toQualityBadge(qualityByRevision.get(revision.id)),
            openReports:
              reportsByLine.get(`${revision.wordId}:${revision.purposeId}:${revision.themeId}`) ??
              noOpenReports,
          }))
          // A grade or feedback filter narrows the content rows, not only the Words.
          .filter((content) => listContentLineMatches(input, content))
          .sort((left, right) => left.purposeName.localeCompare(right.purposeName, 'zh-CN')),
        submittableRevisionIds: submittableRevisionIdsByWord.get(row.word.id) ?? [],
        archivedAt: row.word.archivedAt,
        createdAt: row.word.createdAt,
        updatedAt: row.word.updatedAt,
      }
    }),
    total: totalRow[0]?.total ?? 0,
    page,
    pageSize,
  }
}

export type WordRevisionListItem = {
  themeId: string
  themeName: string
  themeScopeRevisionId: string
  creationMethod: 'manual' | 'agent' | 'import'
  /** Title of the approved scheme an agent revision was generated from. */
  schemeTitle: string | null
  id: string
  purposeId: string
  purposeName: string
  revisionNumber: number
  status: RevisionStatus
  note: string | null
  operatorNote: string | null
  createdByName: string
  submittedAt: Date | null
  approvedAt: Date | null
  createdAt: Date
  hasGeneratedContent: boolean
  reviewReady: boolean
}

export type WordDetail = {
  id: string
  lemma: string
  archivedAt: Date | null
  createdByName: string
  createdAt: Date
  updatedAt: Date
  revisions: WordRevisionListItem[]
}

export async function getWordDetail(id: string, actor: ContentActor): Promise<WordDetail | null> {
  assertContentPermission(actor.role, 'read', '查看词条')

  const [row] = await db
    .select({ word: words, createdByName: adminUsers.name })
    .from(words)
    .innerJoin(adminUsers, eq(words.createdByAdminUserId, adminUsers.id))
    .where(eq(words.id, id))
  if (!row) return null

  const revisionRows = await db
    .select({
      revision: wordRevisions,
      createdByName: adminUsers.name,
      purposeName: learningPurposes.name,
      themeName: contentThemes.name,
      generatedPackageId: generatedContentPackages.id,
      operatorNote: generationRuns.operatorNote,
      schemeTitle: approvedGenerationSchemes.title,
    })
    .from(wordRevisions)
    .innerJoin(adminUsers, eq(wordRevisions.createdByAdminUserId, adminUsers.id))
    .innerJoin(learningPurposes, eq(wordRevisions.purposeId, learningPurposes.id))
    .innerJoin(contentThemes, eq(contentThemes.id, wordRevisions.themeId))
    .leftJoin(generationRuns, eq(generationRuns.id, wordRevisions.generationRunId))
    .leftJoin(
      approvedGenerationSchemes,
      eq(approvedGenerationSchemes.id, generationRuns.approvedGenerationSchemeId),
    )
    .leftJoin(
      generatedContentPackages,
      eq(generatedContentPackages.wordRevisionId, wordRevisions.id),
    )
    .where(eq(wordRevisions.wordId, id))
    .orderBy(desc(wordRevisions.revisionNumber))
  const readiness = await loadReviewReadiness(revisionRows.map((item) => item.revision.id))

  return {
    id: row.word.id,
    lemma: row.word.lemma,
    archivedAt: row.word.archivedAt,
    createdByName: row.createdByName,
    createdAt: row.word.createdAt,
    updatedAt: row.word.updatedAt,
    revisions: revisionRows.map((item) => ({
      id: item.revision.id,
      themeId: item.revision.themeId,
      themeScopeRevisionId: item.revision.themeScopeRevisionId,
      themeName: item.themeName,
      creationMethod: item.revision.creationMethod,
      schemeTitle: item.schemeTitle,
      purposeId: item.revision.purposeId,
      purposeName: item.purposeName,
      revisionNumber: item.revision.revisionNumber,
      status: item.revision.status,
      note: item.revision.note,
      operatorNote: item.operatorNote,
      createdByName: item.createdByName,
      submittedAt: item.revision.submittedAt,
      approvedAt: item.revision.approvedAt,
      createdAt: item.revision.createdAt,
      hasGeneratedContent: Boolean(item.revision.contentHash || item.generatedPackageId),
      reviewReady: readiness.get(item.revision.id)?.ready ?? false,
    })),
  }
}

export async function createWord(
  rawInput: unknown,
  actor: ContentActor,
): Promise<{ wordId: string }> {
  assertContentPermission(actor.role, 'create', '创建词条')
  const parsed = wordInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailed(parsed.error)
  const input = parsed.data

  try {
    return await db.transaction(async (tx) => {
      const [word] = await tx
        .insert(words)
        .values({
          lemma: input.lemma,
          normalizedLemma: normalizeLemma(input.lemma),
          registrationMethod: 'manual',
          createdByAdminUserId: actor.adminUserId,
        })
        .returning({ id: words.id })
      if (!word) throw new ContentServiceError('创建词条失败', 'INVALID_STATE')

      await appendAuditLog(
        actor,
        {
          action: 'word.created',
          targetType: 'word',
          targetId: word.id,
          metadata: { lemma: input.lemma },
        },
        tx,
      )
      return { wordId: word.id }
    })
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ContentServiceError('该单词已存在', 'CONFLICT', {
        lemma: ['该单词已存在（归一化后相同）'],
      })
    }
    throw error
  }
}

export async function updateWord(
  id: string,
  rawInput: unknown,
  actor: ContentActor,
): Promise<void> {
  assertContentPermission(actor.role, 'update', '编辑词条')
  const parsed = wordInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailed(parsed.error)
  const input = parsed.data

  const existing = await getWordDetail(id, actor)
  if (!existing) throw new ContentServiceError('词条不存在', 'NOT_FOUND')
  if (existing.archivedAt) {
    throw new ContentServiceError('词条已归档，请先恢复后再编辑', 'INVALID_STATE')
  }

  try {
    await db.transaction(async (tx) => {
      await tx
        .update(words)
        .set({
          lemma: input.lemma,
          normalizedLemma: normalizeLemma(input.lemma),
          updatedAt: new Date(),
        })
        .where(eq(words.id, id))

      await tx
        .update(wordPronunciationBindings)
        .set({ status: 'stale' })
        .where(
          and(
            eq(wordPronunciationBindings.wordId, id),
            eq(wordPronunciationBindings.status, 'active'),
            ne(wordPronunciationBindings.sourceTextHash, stableGenerationHash(input.lemma)),
          ),
        )

      await appendAuditLog(
        actor,
        {
          action: 'word.updated',
          targetType: 'word',
          targetId: id,
          metadata: { lemma: input.lemma },
        },
        tx,
      )
    })
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ContentServiceError('该单词已存在', 'CONFLICT', {
        lemma: ['该单词已存在（归一化后相同）'],
      })
    }
    throw error
  }
}

const wordBatchArchiveSchema = z.object({
  wordIds: z
    .array(z.uuid().transform((id) => id.toLowerCase()))
    .min(1, '请选择要归档的词条')
    .max(100, '每次最多归档 100 个词条')
    .transform((ids) => [...new Set(ids)].sort()),
})

export async function archiveWords(
  rawIds: unknown,
  actor: ContentActor,
): Promise<{ archivedCount: number }> {
  assertContentPermission(actor.role, 'update', '批量归档词条')
  const parsed = wordBatchArchiveSchema.safeParse({ wordIds: rawIds })
  if (!parsed.success) throw validationFailed(parsed.error)
  const { wordIds } = parsed.data

  return db.transaction(async (tx) => {
    const selected = await tx
      .select({ id: words.id, archivedAt: words.archivedAt })
      .from(words)
      .where(inArray(words.id, wordIds))
      .orderBy(asc(words.id))
      .for('update')
    if (selected.length !== wordIds.length) {
      throw new ContentServiceError('部分词条不存在，请刷新后重新选择', 'NOT_FOUND')
    }
    const activeIds = selected.filter((word) => word.archivedAt === null).map((word) => word.id)
    if (activeIds.length === 0) return { archivedCount: 0 }

    const now = new Date()
    await tx
      .update(words)
      .set({ archivedAt: now, updatedAt: now })
      .where(and(inArray(words.id, activeIds), isNull(words.archivedAt)))
    for (const id of activeIds) {
      await appendAuditLog(actor, { action: 'word.archived', targetType: 'word', targetId: id }, tx)
    }
    return { archivedCount: activeIds.length }
  })
}

export async function setWordArchived(
  id: string,
  archived: boolean,
  actor: ContentActor,
): Promise<void> {
  assertContentPermission(actor.role, 'update', archived ? '归档词条' : '恢复词条')

  const existing = await getWordDetail(id, actor)
  if (!existing) throw new ContentServiceError('词条不存在', 'NOT_FOUND')

  await db.transaction(async (tx) => {
    await tx
      .update(words)
      .set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() })
      .where(eq(words.id, id))
    await appendAuditLog(
      actor,
      {
        action: archived ? 'word.archived' : 'word.restored',
        targetType: 'word',
        targetId: id,
      },
      tx,
    )
  })
}

// ---------------------------------------------------------------------------
// Revision 流转
// ---------------------------------------------------------------------------

const revisionNoteSchema = z.string().trim().max(200, '备注不能超过 200 个字符').optional()
const bulkReviewSubmissionSchema = z.strictObject({
  wordbookId: z.uuid(),
  revisionIds: z
    .array(z.uuid())
    .min(1, '至少选择一个内容版本')
    .max(100, '一次最多提交 100 个内容版本')
    .refine((ids) => new Set(ids).size === ids.length, '不能重复选择同一个内容版本'),
})
const revisionBatchSubmissionSchema = bulkReviewSubmissionSchema.omit({ wordbookId: true })
const bulkReviewApprovalInWordbookSchema = z.strictObject({
  wordbookId: z.uuid(),
  revisionIds: z
    .array(z.uuid())
    .min(1, '至少选择一个内容版本')
    .max(100, '一次最多批准 100 个内容版本')
    .refine((ids) => new Set(ids).size === ids.length, '不能重复选择同一个内容版本'),
})
const bulkReviewApprovalSchema = z.strictObject({
  revisionIds: z
    .array(z.uuid())
    .min(1, '至少选择一个内容版本')
    .max(100, '一次最多批准 100 个内容版本')
    .refine((ids) => new Set(ids).size === ids.length, '不能重复选择同一个内容版本'),
})
const bulkReviewReturnSchema = z.strictObject({
  wordbookId: z.uuid().optional(),
  revisionIds: z
    .array(z.uuid())
    .min(1, '至少选择一个内容版本')
    .max(100, '一次最多退回 100 个内容版本')
    .refine((ids) => new Set(ids).size === ids.length, '不能重复选择同一个内容版本'),
  note: z.unknown(),
})
export async function getRevisionSubmissionReadiness(
  revisionIds: string[],
  actor: ContentActor,
): Promise<Map<string, ReviewReadiness>> {
  assertContentPermission(actor.role, 'read', '查看内容版本')
  return loadReviewReadiness(revisionIds)
}

export async function createNextWordRevision(
  wordId: string,
  actor: ContentActor,
  sourceRevisionId?: string,
): Promise<{ revisionId: string }> {
  return cloneLatestApprovedWordRevision(wordId, actor, sourceRevisionId)
}

type RevisionRow = {
  id: string
  wordId: string
  status: RevisionStatus
  note: string | null
  wordArchivedAt: Date | null
}

async function getRevisionRow(revisionId: string): Promise<RevisionRow | null> {
  const [row] = await db
    .select({
      id: wordRevisions.id,
      wordId: wordRevisions.wordId,
      status: wordRevisions.status,
      note: wordRevisions.note,
      wordArchivedAt: words.archivedAt,
    })
    .from(wordRevisions)
    .innerJoin(words, eq(wordRevisions.wordId, words.id))
    .where(eq(wordRevisions.id, revisionId))
  return row ?? null
}

function parseNote(rawNote: unknown): string | null {
  const parsed = revisionNoteSchema.safeParse(rawNote === '' ? undefined : rawNote)
  if (!parsed.success) {
    throw new ContentServiceError('备注格式不正确', 'VALIDATION_FAILED', {
      note: ['备注不能超过 200 个字符'],
    })
  }
  return parsed.data ?? null
}

async function lockReviewOwners(revisionIds: string[], actor: ContentActor, tx: DbTransaction) {
  const owners = await tx
    .select({ themeId: wordRevisions.themeId, wordId: wordRevisions.wordId })
    .from(wordRevisions)
    .where(inArray(wordRevisions.id, revisionIds))
  await tx
    .select({ id: words.id })
    .from(words)
    .where(inArray(words.id, [...new Set(owners.map((owner) => owner.wordId))]))
    .orderBy(asc(words.id))
    .for('share')
  for (const themeId of [...new Set(owners.map((owner) => owner.themeId))].sort()) {
    await lockThemeForExistingContent(themeId, actor, tx)
  }
}

export async function submitWordRevision(
  revisionId: string,
  rawNote: unknown,
  actor: ContentActor,
): Promise<{ wordId: string }> {
  assertContentPermission(actor.role, 'submit_review', '提交审核')
  const note = parseNote(rawNote)

  const revision = await getRevisionRow(revisionId)
  if (!revision) throw new ContentServiceError('内容版本不存在', 'NOT_FOUND')
  if (revision.wordArchivedAt) {
    throw new ContentServiceError('词条已归档，不能提交审核', 'INVALID_STATE')
  }
  transitionRevisionStatus({
    status: revision.status,
    transition: 'submit_review',
    actorRole: actor.role,
  })

  const succeeded = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ id: wordRevisions.id })
      .from(wordRevisions)
      .where(eq(wordRevisions.id, revisionId))
      .for('update')
    if (!locked) return false
    await lockReviewOwners([revisionId], actor, tx)
    const readiness = await loadReviewReadiness([revisionId], tx)
    const current = readiness.get(revisionId)
    if (!current?.ready) {
      throw new ContentServiceError('内容版本尚未满足送审条件', 'INVALID_STATE', {
        [revisionId]: current?.reasons ?? ['revision_not_found'],
      })
    }
    const updated = await tx
      .update(wordRevisions)
      .set({
        status: 'in_review',
        submittedByAdminUserId: actor.adminUserId,
        submittedAt: new Date(),
        note: note ?? revision.note,
        updatedAt: new Date(),
      })
      .where(and(eq(wordRevisions.id, revisionId), eq(wordRevisions.status, 'draft')))
      .returning({ id: wordRevisions.id })
    if (updated.length === 0) return false

    await tx
      .update(questionRevisions)
      .set({
        status: 'in_review',
        submittedByAdminUserId: actor.adminUserId,
        submittedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(questionRevisions.wordRevisionId, revisionId))

    await appendAuditLog(
      actor,
      {
        action: 'word_revision.submitted',
        targetType: 'word_revision',
        targetId: revisionId,
        metadata: { wordId: revision.wordId },
      },
      tx,
    )
    return true
  })

  if (!succeeded) {
    throw new ContentServiceError('内容版本状态已变化，请刷新后重试', 'INVALID_STATE')
  }
  return { wordId: revision.wordId }
}

/** Shared tail of bulk submission: every revision must be a draft that passes the review checks. */
async function markRevisionsSubmitted(
  tx: DbTransaction,
  revisions: ReadonlyArray<{ id: string; status: RevisionStatus }>,
  actor: ContentActor,
): Promise<void> {
  const revisionIds = revisions.map((revision) => revision.id)
  for (const revision of revisions) {
    transitionRevisionStatus({
      status: revision.status,
      transition: 'submit_review',
      actorRole: actor.role,
    })
  }
  await lockReviewOwners(revisionIds, actor, tx)
  const readiness = await loadReviewReadiness(revisionIds, tx)
  const blocked = revisionIds.filter((revisionId) => !readiness.get(revisionId)?.ready)
  if (blocked.length > 0) {
    throw new ContentServiceError(
      '部分内容版本尚未满足送审条件',
      'INVALID_STATE',
      Object.fromEntries(
        blocked.map((revisionId) => [
          revisionId,
          readiness.get(revisionId)?.reasons ?? ['revision_not_found'],
        ]),
      ),
    )
  }
  const now = new Date()
  const updated = await tx
    .update(wordRevisions)
    .set({
      status: 'in_review',
      submittedByAdminUserId: actor.adminUserId,
      submittedAt: now,
      updatedAt: now,
    })
    .where(and(inArray(wordRevisions.id, revisionIds), eq(wordRevisions.status, 'draft')))
    .returning({ id: wordRevisions.id })
  if (updated.length !== revisionIds.length) {
    throw new ContentServiceError('内容版本状态已变化，请刷新后重试', 'INVALID_STATE')
  }

  await tx
    .update(questionRevisions)
    .set({
      status: 'in_review',
      submittedByAdminUserId: actor.adminUserId,
      submittedAt: now,
      updatedAt: now,
    })
    .where(inArray(questionRevisions.wordRevisionId, revisionIds))
}

/**
 * Submits drafts for review from the word list. Unlike the wordbook variant it does not look at
 * wordbook membership: a word can be reviewed before it joins any wordbook.
 */
export async function submitWordRevisions(
  rawInput: unknown,
  actor: ContentActor,
): Promise<{ submittedCount: number; wordIds: string[] }> {
  assertContentPermission(actor.role, 'submit_review', '批量提交审核')
  const parsed = revisionBatchSubmissionSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailed(parsed.error)
  const { revisionIds } = parsed.data

  return db.transaction(async (tx) => {
    const revisions = await tx
      .select({
        id: wordRevisions.id,
        wordId: wordRevisions.wordId,
        status: wordRevisions.status,
        purposeId: wordRevisions.purposeId,
        themeId: wordRevisions.themeId,
      })
      .from(wordRevisions)
      .where(inArray(wordRevisions.id, revisionIds))
      .orderBy(asc(wordRevisions.id))
      .for('update')
    if (revisions.length !== revisionIds.length) {
      throw new ContentServiceError('部分内容版本不存在，请刷新后重新选择', 'INVALID_STATE')
    }
    const wordIds = [...new Set(revisions.map((revision) => revision.wordId))]
    for (const wordId of [...wordIds].sort()) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${wordId}, 0))`)
    }
    const wordRows = await tx
      .select({ id: words.id, archivedAt: words.archivedAt })
      .from(words)
      .where(inArray(words.id, wordIds))
      .orderBy(asc(words.id))
      .for('update')
    if (wordRows.length !== wordIds.length || wordRows.some((word) => word.archivedAt)) {
      throw new ContentServiceError('部分词条已归档，请刷新后重新选择', 'INVALID_STATE')
    }
    const revisionHistory = await tx
      .select({
        id: wordRevisions.id,
        wordId: wordRevisions.wordId,
        purposeId: wordRevisions.purposeId,
        themeId: wordRevisions.themeId,
      })
      .from(wordRevisions)
      .where(inArray(wordRevisions.wordId, wordIds))
      .orderBy(desc(wordRevisions.revisionNumber))
    const latestByWordPurpose = new Map<string, string>()
    for (const revision of revisionHistory) {
      const key = `${revision.wordId}:${revision.purposeId}:${revision.themeId}`
      if (!latestByWordPurpose.has(key)) latestByWordPurpose.set(key, revision.id)
    }
    if (
      revisions.some(
        (revision) =>
          latestByWordPurpose.get(
            `${revision.wordId}:${revision.purposeId}:${revision.themeId}`,
          ) !== revision.id,
      )
    ) {
      throw new ContentServiceError('部分词条已有更新的内容版本，请刷新后重新选择', 'INVALID_STATE')
    }
    await markRevisionsSubmitted(tx, revisions, actor)
    for (const revision of revisions) {
      await appendAuditLog(
        actor,
        {
          action: 'word_revision.submitted',
          targetType: 'word_revision',
          targetId: revision.id,
          metadata: { wordId: revision.wordId },
        },
        tx,
      )
    }
    return { submittedCount: revisions.length, wordIds }
  })
}

/**
 * Locks a wordbook and the selected revisions for bulk review from its detail page. Each revision
 * must be the latest of an active member's version line in the wordbook's purpose and theme.
 */
async function lockWordbookRevisions(
  tx: DbTransaction,
  wordbookId: string,
  revisionIds: readonly string[],
  verb: string,
) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`wordbook-management:${wordbookId}`}, 0))`,
  )
  const [wordbook] = await tx
    .select({
      id: wordbooks.id,
      archivedAt: wordbooks.archivedAt,
      purposeId: wordbooks.purposeId,
      themeId: wordbooks.themeId,
    })
    .from(wordbooks)
    .where(eq(wordbooks.id, wordbookId))
    .limit(1)
  if (!wordbook) throw new ContentServiceError('词本不存在', 'NOT_FOUND')
  if (wordbook.archivedAt) {
    throw new ContentServiceError(`已归档词本不能${verb}`, 'INVALID_STATE')
  }

  const revisions = await tx
    .select({
      id: wordRevisions.id,
      wordId: wordRevisions.wordId,
      status: wordRevisions.status,
      purposeId: wordRevisions.purposeId,
      themeId: wordRevisions.themeId,
    })
    .from(wordRevisions)
    .where(inArray(wordRevisions.id, revisionIds))
    .orderBy(asc(wordRevisions.id))
    .for('update')
  if (revisions.length !== revisionIds.length) {
    throw new ContentServiceError('部分内容版本不存在，请刷新后重新选择', 'INVALID_STATE')
  }
  if (
    revisions.some(
      (revision) =>
        revision.purposeId !== wordbook.purposeId || revision.themeId !== wordbook.themeId,
    )
  ) {
    throw new ContentServiceError('只能处理当前词本学习用途的内容', 'INVALID_STATE')
  }
  const wordIds = revisions.map((revision) => revision.wordId)
  if (new Set(wordIds).size !== wordIds.length) {
    throw new ContentServiceError('同一词条只能选择一个内容版本', 'VALIDATION_FAILED')
  }
  for (const wordId of [...wordIds].sort()) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${wordId}, 0))`)
  }

  const wordRows = await tx
    .select({ id: words.id, archivedAt: words.archivedAt })
    .from(words)
    .where(inArray(words.id, wordIds))
    .orderBy(asc(words.id))
    .for('update')
  if (wordRows.length !== wordIds.length || wordRows.some((word) => word.archivedAt)) {
    throw new ContentServiceError('部分词条已归档，请刷新后重新选择', 'INVALID_STATE')
  }

  const memberships = await tx
    .select({ wordId: wordbookWords.wordId, archivedAt: wordbookWords.archivedAt })
    .from(wordbookWords)
    .where(and(eq(wordbookWords.wordbookId, wordbookId), inArray(wordbookWords.wordId, wordIds)))
  if (
    memberships.length !== wordIds.length ||
    memberships.some((membership) => membership.archivedAt)
  ) {
    throw new ContentServiceError('部分词条已不在当前词本中，请刷新后重新选择', 'INVALID_STATE')
  }

  const revisionHistory = await tx
    .select({
      id: wordRevisions.id,
      wordId: wordRevisions.wordId,
      revisionNumber: wordRevisions.revisionNumber,
    })
    .from(wordRevisions)
    .where(
      and(
        inArray(wordRevisions.wordId, wordIds),
        eq(wordRevisions.purposeId, wordbook.purposeId),
        eq(wordRevisions.themeId, wordbook.themeId),
      ),
    )
    .orderBy(desc(wordRevisions.revisionNumber))
  const latestByWord = new Map<string, string>()
  for (const revision of revisionHistory) {
    if (!latestByWord.has(revision.wordId)) latestByWord.set(revision.wordId, revision.id)
  }
  if (revisions.some((revision) => latestByWord.get(revision.wordId) !== revision.id)) {
    throw new ContentServiceError('部分词条已有更新的内容版本，请刷新后重新选择', 'INVALID_STATE')
  }

  return revisions
}

export async function submitWordbookRevisions(
  rawInput: unknown,
  actor: ContentActor,
): Promise<{ submittedCount: number; wordIds: string[] }> {
  assertContentPermission(actor.role, 'submit_review', '批量提交审核')
  const parsed = bulkReviewSubmissionSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailed(parsed.error)
  const { wordbookId, revisionIds } = parsed.data

  return db.transaction(async (tx) => {
    const revisions = await lockWordbookRevisions(tx, wordbookId, revisionIds, '批量提交审核')
    const wordIds = revisions.map((revision) => revision.wordId)
    await markRevisionsSubmitted(tx, revisions, actor)

    for (const revision of revisions) {
      await appendAuditLog(
        actor,
        {
          action: 'word_revision.submitted',
          targetType: 'word_revision',
          targetId: revision.id,
          metadata: { wordId: revision.wordId, wordbookId },
        },
        tx,
      )
    }
    await appendAuditLog(
      actor,
      {
        action: 'word_revisions.bulk_submitted',
        targetType: 'wordbook',
        targetId: wordbookId,
        metadata: { revisionIds, wordIds, submittedCount: revisions.length },
      },
      tx,
    )
    return { submittedCount: revisions.length, wordIds }
  })
}

export async function approveWordRevision(
  revisionId: string,
  actor: ContentActor,
): Promise<{ wordId: string }> {
  assertContentPermission(actor.role, 'approve', '审核内容版本')

  const revision = await getRevisionRow(revisionId)
  if (!revision) throw new ContentServiceError('内容版本不存在', 'NOT_FOUND')
  transitionRevisionStatus({
    status: revision.status,
    transition: 'approve',
    actorRole: actor.role,
  })

  const succeeded = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ id: wordRevisions.id })
      .from(wordRevisions)
      .where(eq(wordRevisions.id, revisionId))
      .for('update')
    if (!locked) return false
    await lockReviewOwners([revisionId], actor, tx)
    const readiness = await loadReviewReadiness([revisionId], tx)
    const current = readiness.get(revisionId)
    if (!current?.ready) {
      throw new ContentServiceError('内容版本尚未满足批准条件', 'INVALID_STATE', {
        [revisionId]: current?.reasons ?? ['revision_not_found'],
      })
    }
    const updated = await tx
      .update(wordRevisions)
      .set({
        status: 'approved',
        approvedByAdminUserId: actor.adminUserId,
        approvedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(wordRevisions.id, revisionId), eq(wordRevisions.status, 'in_review')))
      .returning({ id: wordRevisions.id })
    if (updated.length === 0) return false

    await tx
      .update(questionRevisions)
      .set({
        status: 'approved',
        approvedByAdminUserId: actor.adminUserId,
        approvedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(questionRevisions.wordRevisionId, revisionId))

    await appendAuditLog(
      actor,
      {
        action: 'word_revision.approved',
        targetType: 'word_revision',
        targetId: revisionId,
        metadata: { wordId: revision.wordId },
      },
      tx,
    )
    return true
  })

  if (!succeeded) {
    throw new ContentServiceError('内容版本状态已变化，请刷新后重试', 'INVALID_STATE')
  }
  return { wordId: revision.wordId }
}

/** Shared tail of bulk approval: every revision must be in review and pass the review checks. */
async function markRevisionsApproved(
  tx: DbTransaction,
  revisions: ReadonlyArray<{ id: string; wordId: string; status: RevisionStatus }>,
  actor: ContentActor,
  auditMetadata: Record<string, string> = {},
): Promise<void> {
  const revisionIds = revisions.map((revision) => revision.id)
  await lockReviewOwners(revisionIds, actor, tx)
  const readiness = await loadReviewReadiness(revisionIds, tx)
  const fieldErrors: Record<string, string[]> = {}
  for (const revision of revisions) {
    const reasons: string[] = [...(readiness.get(revision.id)?.reasons ?? ['revision_not_found'])]
    if (revision.status !== 'in_review') reasons.unshift('not_in_review')
    if (reasons.length > 0) fieldErrors[revision.id] = reasons
  }
  if (Object.keys(fieldErrors).length > 0) {
    throw new ContentServiceError('部分内容版本尚未满足批准条件', 'INVALID_STATE', fieldErrors)
  }
  const now = new Date()
  const updated = await tx
    .update(wordRevisions)
    .set({
      status: 'approved',
      approvedByAdminUserId: actor.adminUserId,
      approvedAt: now,
      updatedAt: now,
    })
    .where(and(inArray(wordRevisions.id, revisionIds), eq(wordRevisions.status, 'in_review')))
    .returning({ id: wordRevisions.id })
  if (updated.length !== revisionIds.length) {
    throw new ContentServiceError('内容版本状态已变化，请刷新后重试', 'INVALID_STATE')
  }
  await tx
    .update(questionRevisions)
    .set({
      status: 'approved',
      approvedByAdminUserId: actor.adminUserId,
      approvedAt: now,
      updatedAt: now,
    })
    .where(inArray(questionRevisions.wordRevisionId, revisionIds))
  for (const revision of revisions) {
    await appendAuditLog(
      actor,
      {
        action: 'word_revision.approved',
        targetType: 'word_revision',
        targetId: revision.id,
        metadata: { wordId: revision.wordId, bulk: true, ...auditMetadata },
      },
      tx,
    )
  }
}

export async function approveWordRevisions(
  rawInput: unknown,
  actor: ContentActor,
): Promise<{ approvedCount: number; wordIds: string[] }> {
  assertContentPermission(actor.role, 'approve', '批量批准内容版本')
  const parsed = bulkReviewApprovalSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailed(parsed.error)
  const revisionIds = [...parsed.data.revisionIds].sort()
  return db.transaction(async (tx) => {
    const revisions = await lockRevisions(tx, revisionIds)
    await markRevisionsApproved(tx, revisions, actor)
    const wordIds = revisions.map((revision) => revision.wordId)
    await appendAuditLog(
      actor,
      {
        action: 'word_revisions.bulk_approved',
        targetType: 'word_revision_batch',
        metadata: { revisionIds, wordIds, approvedCount: revisions.length },
      },
      tx,
    )
    return { approvedCount: revisions.length, wordIds }
  })
}

/**
 * Approves members' content from the wordbook detail page (ADR 0106). Drafts are submitted and
 * approved in the same transaction, so the status still moves draft → in_review → approved and both
 * steps are audited; versions already in review are approved directly.
 */
export async function approveWordbookRevisions(
  rawInput: unknown,
  actor: ContentActor,
): Promise<{ approvedCount: number; submittedCount: number; wordIds: string[] }> {
  assertContentPermission(actor.role, 'approve', '批量批准内容版本')
  const parsed = bulkReviewApprovalInWordbookSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailed(parsed.error)
  const { wordbookId, revisionIds } = parsed.data

  return db.transaction(async (tx) => {
    const revisions = await lockWordbookRevisions(tx, wordbookId, revisionIds, '批量批准')
    const wordIds = revisions.map((revision) => revision.wordId)
    const drafts = revisions.filter((revision) => revision.status === 'draft')
    if (drafts.length > 0) {
      await markRevisionsSubmitted(tx, drafts, actor)
      for (const revision of drafts) {
        await appendAuditLog(
          actor,
          {
            action: 'word_revision.submitted',
            targetType: 'word_revision',
            targetId: revision.id,
            metadata: { wordId: revision.wordId, wordbookId },
          },
          tx,
        )
      }
    }
    const submitted = new Set(drafts.map((revision) => revision.id))
    await markRevisionsApproved(
      tx,
      revisions.map((revision) =>
        submitted.has(revision.id) ? { ...revision, status: 'in_review' as const } : revision,
      ),
      actor,
      { wordbookId },
    )
    await appendAuditLog(
      actor,
      {
        action: 'word_revisions.bulk_approved',
        targetType: 'wordbook',
        targetId: wordbookId,
        metadata: {
          revisionIds,
          wordIds,
          approvedCount: revisions.length,
          submittedCount: drafts.length,
        },
      },
      tx,
    )
    return { approvedCount: revisions.length, submittedCount: drafts.length, wordIds }
  })
}

export async function returnWordRevision(
  revisionId: string,
  rawNote: unknown,
  actor: ContentActor,
): Promise<{ wordId: string }> {
  assertContentPermission(actor.role, 'approve', '退回内容版本')
  const note = requireReturnNote(rawNote)

  const revision = await getRevisionRow(revisionId)
  if (!revision) throw new ContentServiceError('内容版本不存在', 'NOT_FOUND')
  transitionRevisionStatus({
    status: revision.status,
    transition: 'return_to_draft',
    actorRole: actor.role,
  })

  const succeeded = await db.transaction(async (tx) => {
    const updated = await tx
      .update(wordRevisions)
      .set({
        status: 'draft',
        note,
        updatedAt: new Date(),
      })
      .where(and(eq(wordRevisions.id, revisionId), eq(wordRevisions.status, 'in_review')))
      .returning({ id: wordRevisions.id })
    if (updated.length === 0) return false

    await tx
      .update(questionRevisions)
      .set({ status: 'draft', updatedAt: new Date() })
      .where(eq(questionRevisions.wordRevisionId, revisionId))

    await appendAuditLog(
      actor,
      {
        action: 'word_revision.returned',
        targetType: 'word_revision',
        targetId: revisionId,
        metadata: { wordId: revision.wordId, note },
      },
      tx,
    )
    return true
  })

  if (!succeeded) {
    throw new ContentServiceError('内容版本状态已变化，请刷新后重试', 'INVALID_STATE')
  }
  return { wordId: revision.wordId }
}

function requireReturnNote(rawNote: unknown): string {
  const note = parseNote(rawNote)
  if (!note) {
    throw new ContentServiceError('请填写退回原因', 'VALIDATION_FAILED', {
      note: ['退回原因不能为空'],
    })
  }
  return note
}

/**
 * Returns the selected in-review revisions to draft with one shared reason. Revisions in any other
 * status are skipped and counted; each returned revision is audited like a single return. With a
 * wordbook, the selection is checked against that wordbook as bulk submission and approval are.
 */
export async function returnWordRevisions(
  rawInput: unknown,
  actor: ContentActor,
): Promise<{ returnedCount: number; skippedCount: number; wordIds: string[] }> {
  assertContentPermission(actor.role, 'approve', '批量退回内容版本')
  const parsed = bulkReviewReturnSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailed(parsed.error)
  const { wordbookId } = parsed.data
  const note = requireReturnNote(parsed.data.note)
  const revisionIds = [...parsed.data.revisionIds].sort()

  return db.transaction(async (tx) => {
    const revisions = wordbookId
      ? await lockWordbookRevisions(tx, wordbookId, revisionIds, '退回内容版本')
      : await lockRevisions(tx, revisionIds)
    const returning = revisions.filter((revision) => revision.status === 'in_review')
    if (returning.length === 0) {
      throw new ContentServiceError('所选内容版本都不在审核中，请刷新后重试', 'INVALID_STATE')
    }
    for (const revision of returning) {
      transitionRevisionStatus({
        status: revision.status,
        transition: 'return_to_draft',
        actorRole: actor.role,
      })
    }
    const returningIds = returning.map((revision) => revision.id)
    const now = new Date()
    const updated = await tx
      .update(wordRevisions)
      .set({ status: 'draft', note, updatedAt: now })
      .where(and(inArray(wordRevisions.id, returningIds), eq(wordRevisions.status, 'in_review')))
      .returning({ id: wordRevisions.id })
    if (updated.length !== returningIds.length) {
      throw new ContentServiceError('内容版本状态已变化，请刷新后重试', 'INVALID_STATE')
    }
    await tx
      .update(questionRevisions)
      .set({ status: 'draft', updatedAt: now })
      .where(inArray(questionRevisions.wordRevisionId, returningIds))

    for (const revision of returning) {
      await appendAuditLog(
        actor,
        {
          action: 'word_revision.returned',
          targetType: 'word_revision',
          targetId: revision.id,
          metadata: {
            wordId: revision.wordId,
            note,
            bulk: true,
            ...(wordbookId ? { wordbookId } : {}),
          },
        },
        tx,
      )
    }
    const wordIds = returning.map((revision) => revision.wordId)
    const skippedCount = revisions.length - returning.length
    await appendAuditLog(
      actor,
      {
        action: 'word_revisions.bulk_returned',
        ...(wordbookId
          ? { targetType: 'wordbook', targetId: wordbookId }
          : { targetType: 'word_revision_batch' }),
        metadata: {
          revisionIds: returningIds,
          wordIds,
          note,
          returnedCount: returning.length,
          skippedCount,
        },
      },
      tx,
    )
    return { returnedCount: returning.length, skippedCount, wordIds }
  })
}

/** Locks the given revisions and their words, in a stable order, for a bulk review transition. */
async function lockRevisions(tx: DbTransaction, revisionIds: readonly string[]) {
  const revisions = await tx
    .select({
      id: wordRevisions.id,
      wordId: wordRevisions.wordId,
      status: wordRevisions.status,
    })
    .from(wordRevisions)
    .where(inArray(wordRevisions.id, revisionIds))
    .orderBy(asc(wordRevisions.id))
    .for('update')
  if (revisions.length !== revisionIds.length) {
    throw new ContentServiceError('部分内容版本不存在', 'INVALID_STATE', {
      revisions: ['revision_not_found'],
    })
  }
  for (const wordId of [...new Set(revisions.map((revision) => revision.wordId))].sort()) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${wordId}, 0))`)
  }
  return revisions
}

// ---------------------------------------------------------------------------
// 审核队列
// ---------------------------------------------------------------------------

export type ReviewQueueItem = {
  themeName: string
  themeId: string
  revisionId: string
  wordId: string
  lemma: string
  revisionNumber: number
  purposeName: string
  note: string | null
  operatorNote: string | null
  submittedByName: string
  submittedByAdminUserId: string
  submittedAt: Date
  contentHash: string | null
  /** Wordbooks of the revision's learning purpose that contain the word. */
  wordbooks: Array<{ id: string; name: string }>
  readiness: ReviewReadiness
}

/** Revisions waiting for review across all purposes; drives the navigation and tab counts. */
export async function countReviewQueue(actor: ContentActor): Promise<number> {
  assertContentPermission(actor.role, 'read', '查看审核队列')
  const [row] = await db
    .select({ total: count() })
    .from(wordRevisions)
    .where(eq(wordRevisions.status, 'in_review'))
  return row?.total ?? 0
}

/**
 * `latest` can be approved, `outdated` has a newer version in the same content line and can only be
 * returned, and `replaces_published` holds back a published word: releases keep its online snapshot
 * until the newer version is approved (ADR 0112).
 */
export const reviewQueueVersionFilters = ['latest', 'replaces_published', 'outdated'] as const
export type ReviewQueueVersionFilter = (typeof reviewQueueVersionFilters)[number]

const publishedRevisions = alias(wordRevisions, 'published_word_revisions')

/** An earlier version of the same content line is online in this environment. */
function replacesPublished() {
  return exists(
    db
      .select({ id: wordbookReleaseItems.id })
      .from(wordbookReleaseItems)
      .innerJoin(wordbookReleases, eq(wordbookReleases.id, wordbookReleaseItems.releaseId))
      .innerJoin(publishedRevisions, eq(publishedRevisions.id, wordbookReleaseItems.wordRevisionId))
      .where(
        and(
          eq(wordbookReleases.status, 'active'),
          eq(wordbookReleases.environment, getServerEnvironment().APP_ENV),
          eq(publishedRevisions.wordId, wordRevisions.wordId),
          eq(publishedRevisions.purposeId, wordRevisions.purposeId),
          eq(publishedRevisions.themeId, wordRevisions.themeId),
          lt(publishedRevisions.revisionNumber, wordRevisions.revisionNumber),
        ),
      ),
  )
}

export async function listReviewQueue(
  input: {
    page?: number
    pageSize?: number
    wordbookId?: string
    purposeId?: string
    themeId?: string
    /** Several entries find exactly those words, like the other admin lists. */
    query?: string
    version?: ReviewQueueVersionFilter
  },
  actor: ContentActor,
): Promise<Page<ReviewQueueItem>> {
  assertContentPermission(actor.role, 'read', '查看审核队列')
  const { page, pageSize, offset } = normalizePage(input)

  const conditions: SQL[] = [eq(wordRevisions.status, 'in_review')]
  if (input.purposeId) conditions.push(eq(wordRevisions.purposeId, input.purposeId))
  if (input.themeId) conditions.push(eq(wordRevisions.themeId, input.themeId))
  const wordSearch = wordSearchCondition(input.query)
  if (wordSearch) conditions.push(wordSearch)
  if (input.version === 'outdated') conditions.push(not(latestInLine()))
  else if (input.version) conditions.push(latestInLine())
  if (input.version === 'replaces_published') conditions.push(replacesPublished())
  if (input.wordbookId) {
    if (!z.uuid().safeParse(input.wordbookId).success) {
      return { items: [], total: 0, page, pageSize }
    }
    conditions.push(
      sql`exists (
        select 1 from ${wordbookWords}
        inner join ${wordbooks} on ${wordbooks.id} = ${wordbookWords.wordbookId}
        where ${wordbookWords.wordbookId} = ${input.wordbookId}
          and ${wordbookWords.wordId} = ${wordRevisions.wordId}
          and ${wordbookWords.archivedAt} is null
          and ${wordbooks.purposeId} = ${wordRevisions.purposeId}
          and ${wordbooks.themeId} = ${wordRevisions.themeId}
      )`,
    )
  }

  const [rows, totalRow] = await Promise.all([
    db
      .select({
        revisionId: wordRevisions.id,
        wordId: wordRevisions.wordId,
        lemma: words.lemma,
        revisionNumber: wordRevisions.revisionNumber,
        purposeId: wordRevisions.purposeId,
        themeId: wordRevisions.themeId,
        purposeName: learningPurposes.name,
        themeName: contentThemes.name,
        note: wordRevisions.note,
        operatorNote: generationRuns.operatorNote,
        submittedByName: adminUsers.name,
        submittedByAdminUserId: wordRevisions.submittedByAdminUserId,
        submittedAt: wordRevisions.submittedAt,
        contentHash: wordRevisions.contentHash,
      })
      .from(wordRevisions)
      .innerJoin(words, eq(wordRevisions.wordId, words.id))
      .innerJoin(adminUsers, eq(wordRevisions.submittedByAdminUserId, adminUsers.id))
      .innerJoin(learningPurposes, eq(learningPurposes.id, wordRevisions.purposeId))
      .innerJoin(contentThemes, eq(contentThemes.id, wordRevisions.themeId))
      .leftJoin(generationRuns, eq(generationRuns.id, wordRevisions.generationRunId))
      .where(and(...conditions))
      // An import submits a whole wordbook at one instant; the later keys keep its pages stable.
      .orderBy(asc(wordRevisions.submittedAt), asc(words.normalizedLemma), asc(wordRevisions.id))
      .limit(pageSize)
      .offset(offset),
    db
      .select({ total: count() })
      .from(wordRevisions)
      .innerJoin(words, eq(wordRevisions.wordId, words.id))
      .where(and(...conditions)),
  ])

  const readiness = await loadReviewReadiness(rows.map((row) => row.revisionId))
  const memberships = rows.length
    ? await db
        .select({
          wordId: wordbookWords.wordId,
          purposeId: wordbooks.purposeId,
          themeId: wordbooks.themeId,
          id: wordbooks.id,
          name: wordbooks.name,
        })
        .from(wordbookWords)
        .innerJoin(wordbooks, eq(wordbooks.id, wordbookWords.wordbookId))
        .where(
          and(
            inArray(
              wordbookWords.wordId,
              rows.map((row) => row.wordId),
            ),
            isNull(wordbookWords.archivedAt),
            isNull(wordbooks.archivedAt),
          ),
        )
        .orderBy(asc(wordbooks.name))
    : []
  return {
    items: rows.flatMap((row) =>
      row.submittedAt && row.submittedByAdminUserId
        ? [
            {
              revisionId: row.revisionId,
              wordId: row.wordId,
              lemma: row.lemma,
              revisionNumber: row.revisionNumber,
              purposeName: row.purposeName,
              themeId: row.themeId,
              themeName: row.themeName,
              note: row.note,
              operatorNote: row.operatorNote,
              submittedByName: row.submittedByName,
              submittedByAdminUserId: row.submittedByAdminUserId,
              submittedAt: row.submittedAt,
              contentHash: row.contentHash,
              wordbooks: memberships
                .filter(
                  (item) =>
                    item.wordId === row.wordId &&
                    item.purposeId === row.purposeId &&
                    item.themeId === row.themeId,
                )
                .map((item) => ({ id: item.id, name: item.name })),
              readiness: readiness.get(row.revisionId) ?? {
                revisionId: row.revisionId,
                ready: false,
                hasGeneratedContent: false,
                contentHash: row.contentHash,
                reasons: ['revision_not_found'],
              },
            },
          ]
        : [],
    ),
    total: totalRow[0]?.total ?? 0,
    page,
    pageSize,
  }
}
