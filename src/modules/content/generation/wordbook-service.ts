import { randomUUID } from 'node:crypto'
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from 'drizzle-orm'
import type { PgColumn } from 'drizzle-orm/pg-core'
import { z } from 'zod'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import {
  contentThemes,
  generationBatchPurposes,
  generationRuns,
  learningPurposes,
  ttsJobItems,
  ttsJobs,
  wordbookReleases,
  wordbooks,
  wordbookWords,
  wordRevisions,
  words,
} from '@/db/schema'
import { appendAuditLog, type DbTransaction } from '@/modules/audit/service'
import { hasAdminPermission, isAdminRole } from '@/modules/auth/roles'
import {
  type ContentActor,
  ContentServiceError,
  getRevisionSubmissionReadiness,
} from '@/modules/content/service'
import {
  getContentTheme,
  listContentThemeOptions,
  lockThemeForExistingContent,
  lockThemeForNewUse,
} from '@/modules/content/theme-service'
import { escapeLike } from '@/modules/content/word-rules'
import { wordSearchCondition } from '@/modules/content/word-search'
import {
  pickRandomWordbookCoverPresetKey,
  type WordbookCoverDto,
  type WordbookCoverPresetKey,
  wordbookCoverPresetKeySchema,
} from '@/modules/content/wordbook-cover-presets'
import {
  coverWordbookNameSchema,
  coverWordbookTitleEnSchema,
  getWordbookCover,
} from '@/modules/content/wordbook-cover-titles'
import { wordbookDescriptionSchema } from '@/modules/content/wordbook-description'
import { clearWordbookTierAssignments } from '@/modules/system-parameters/service'
import { createWordbookEntitlementService } from '@/modules/wordbook-entitlements/service'
import { learningPurposeCodeSchema, learningPurposeNameSchema } from './learning-purpose'
import {
  ensureLearningPurpose,
  listLearningPurposes,
  lockLearningPurposeForNewUse,
} from './learning-purpose-service'
import { shuffleMemberWordIds } from './member-order'

export type WordbookArchivedFilter = 'active' | 'archived' | 'all'
export type MemberArchivedFilter = 'active' | 'archived' | 'all'

const wordbookMetadataSchema = z.strictObject({
  name: coverWordbookNameSchema,
  titleEn: coverWordbookTitleEnSchema,
  description: wordbookDescriptionSchema.optional().default(''),
})
const createWordbookSchema = z.union([
  wordbookMetadataSchema.extend({
    purposeId: z.uuid('请选择学习用途'),
    themeId: z.uuid('请选择内容主题'),
  }),
  wordbookMetadataSchema.extend({
    newPurposeName: learningPurposeNameSchema,
    themeId: z.uuid('请选择内容主题'),
  }),
])
const updateWordbookSchema = wordbookMetadataSchema
  .extend({
    coverPresetKey: wordbookCoverPresetKeySchema.optional(),
    expectedCoverPresetKey: wordbookCoverPresetKeySchema.optional(),
  })
  .refine(
    (input) => input.coverPresetKey === undefined || input.expectedCoverPresetKey !== undefined,
    {
      path: ['coverPresetKey'],
      message: '请重新打开编辑词本后选择封面',
    },
  )
const batchMemberSchema = z.strictObject({
  wordIds: z.array(z.uuid()).min(1, '至少选择一个词条').max(100, '一次最多加入 100 个词条'),
})
const WORDBOOK_MEMBER_PAGE_SIZE = 50

function assertContentPermission(
  actor: ContentActor,
  permission: 'read' | 'create' | 'update',
  label: string,
): void {
  if (!isAdminRole(actor.role) || !hasAdminPermission(actor.role, { content: [permission] })) {
    throw new ContentServiceError(`当前角色无权${label}`, 'INSUFFICIENT_PERMISSION')
  }
}

function validationFailed(error: z.ZodError): ContentServiceError {
  return new ContentServiceError(
    '请检查表单输入',
    'VALIDATION_FAILED',
    z.flattenError(error).fieldErrors as Record<string, string[]>,
  )
}

function isUniqueViolation(error: unknown): boolean {
  const candidate = error as { code?: unknown; cause?: { code?: unknown } }
  return candidate.code === '23505' || candidate.cause?.code === '23505'
}

function archivedCondition(column: PgColumn, filter: WordbookArchivedFilter | undefined) {
  if (filter === 'archived') return isNotNull(column)
  if (filter === 'all') return undefined
  return isNull(column)
}

async function lockWordbook(tx: DbTransaction, wordbookId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`wordbook-management:${wordbookId}`}, 0))`,
  )
  const [wordbook] = await tx.select().from(wordbooks).where(eq(wordbooks.id, wordbookId)).limit(1)
  if (!wordbook) throw new ContentServiceError('词本不存在', 'NOT_FOUND')
  return wordbook
}

export type WordbookStatusCounts = {
  notStarted: number
  running: number
  failed: number
  draft: number
  inReview: number
  approved: number
}

export type WordbookCardDto = {
  id: string
  code: string
  name: string
  titleEn: string | null
  coverPresetKey: WordbookCoverPresetKey
  cover: WordbookCoverDto
  description: string | null
  purposeCode: string
  purposeName: string
  themeId: string
  themeName: string
  scenes: string[]
  /** Paid wordbooks need an entitlement beyond the trial words (ADR 0104). */
  accessTier: 'free' | 'paid'
  archivedAt: Date | null
  createdAt: Date
  updatedAt: Date
  memberCount: number
  /** Version of the release learners currently read; null when nothing is published. */
  publishedVersion: number | null
  /** Set when archiving would be refused; restoring is never blocked. */
  archiveBlock: WordbookArchiveBlock | null
  lastRunAt: Date | null
  statusCounts: WordbookStatusCounts
}

export type WordbookAssociationOptionDto = {
  id: string
  name: string
  purposeCode: string
  purposeName: string
  themeId: string
}

export async function listWordbookAssociationOptions(
  actor: ContentActor,
): Promise<WordbookAssociationOptionDto[]> {
  assertContentPermission(actor, 'read', '查看词本')
  return db
    .select({
      id: wordbooks.id,
      name: wordbooks.name,
      purposeCode: learningPurposes.code,
      purposeName: learningPurposes.name,
      themeId: wordbooks.themeId,
    })
    .from(wordbooks)
    .innerJoin(learningPurposes, eq(learningPurposes.id, wordbooks.purposeId))
    .where(isNull(wordbooks.archivedAt))
    .orderBy(asc(wordbooks.name), asc(wordbooks.code))
}

export async function listWordbookPurposeOptions(actor: ContentActor) {
  assertContentPermission(actor, 'create', '创建词本')
  const purposes = await listLearningPurposes()
  return purposes.map(({ id, name }) => ({ id, name }))
}

export async function listWordbookFilterPurposeOptions(actor: ContentActor) {
  assertContentPermission(actor, 'read', '查看词本')
  return listLearningPurposes(db, { includeArchived: true })
}

/** Purposes a new wordbook may use: archived ones are for existing wordbooks only (ADR 0113). */
export async function listWordbookCreatePurposeOptions(actor: ContentActor) {
  assertContentPermission(actor, 'read', '查看词本')
  return listLearningPurposes(db)
}

export async function listWordbooks(
  input: {
    query?: string
    purpose?: string
    archived?: WordbookArchivedFilter
    access?: 'free' | 'paid'
    /** Inclusive start and exclusive end of the creation time range. */
    createdFrom?: Date
    createdBefore?: Date
    page?: number
    pageSize?: number
    /** Every match on one page: the admin list groups by purpose and must not split a group. */
    all?: boolean
  },
  actor: ContentActor,
): Promise<{ items: WordbookCardDto[]; total: number; page: number; pageSize: number }> {
  assertContentPermission(actor, 'read', '查看词本')
  const pageSize = Math.min(Math.max(Math.trunc(input.pageSize ?? 12), 1), 48)
  const page = input.all ? 1 : Math.max(Math.trunc(input.page ?? 1), 1)
  const query = input.query?.trim()
  const where = and(
    query
      ? or(
          ilike(wordbooks.name, `%${escapeLike(query)}%`),
          ilike(wordbooks.code, `%${escapeLike(query)}%`),
        )
      : undefined,
    input.purpose && learningPurposeCodeSchema.safeParse(input.purpose).success
      ? eq(learningPurposes.code, input.purpose)
      : undefined,
    archivedCondition(wordbooks.archivedAt, input.archived),
    input.access ? eq(wordbooks.accessTier, input.access) : undefined,
    input.createdFrom ? gte(wordbooks.createdAt, input.createdFrom) : undefined,
    input.createdBefore ? lt(wordbooks.createdAt, input.createdBefore) : undefined,
  )
  const listQuery = db
    .select({
      wordbook: wordbooks,
      purposeCode: learningPurposes.code,
      purposeName: learningPurposes.name,
      themeName: contentThemes.name,
    })
    .from(wordbooks)
    .innerJoin(learningPurposes, eq(learningPurposes.id, wordbooks.purposeId))
    .innerJoin(contentThemes, eq(contentThemes.id, wordbooks.themeId))
    .where(where)
    // The purpose with the newest wordbook first, newest wordbook first within each purpose.
    .orderBy(
      desc(sql`max(${wordbooks.createdAt}) over (partition by ${wordbooks.purposeId})`),
      asc(wordbooks.purposeId),
      desc(wordbooks.createdAt),
      desc(wordbooks.id),
    )
    .$dynamic()
  const [[totalRow], rows] = await Promise.all([
    db
      .select({ value: count() })
      .from(wordbooks)
      .innerJoin(learningPurposes, eq(learningPurposes.id, wordbooks.purposeId))
      .where(where),
    input.all ? listQuery : listQuery.limit(pageSize).offset((page - 1) * pageSize),
  ])
  const total = totalRow?.value ?? 0
  const ids = rows.map((row) => row.wordbook.id)
  if (ids.length === 0) return { items: [], total, page, pageSize: input.all ? total : pageSize }
  const activeReleases = await db
    .select({ wordbookId: wordbookReleases.wordbookId, version: wordbookReleases.version })
    .from(wordbookReleases)
    .where(
      and(
        inArray(wordbookReleases.wordbookId, ids),
        eq(wordbookReleases.environment, getServerEnvironment().APP_ENV),
        eq(wordbookReleases.status, 'active'),
      ),
    )
  const themeOptions = await listContentThemeOptions(actor, { includeArchived: true })
  const archiveBlocks = await getWordbookArchiveBlocks(db, ids)
  const publishedVersionByBook = new Map(
    activeReleases.map((release) => [release.wordbookId, release.version]),
  )
  const memberships = await db
    .select({ wordbookId: wordbookWords.wordbookId, wordId: wordbookWords.wordId })
    .from(wordbookWords)
    .where(and(inArray(wordbookWords.wordbookId, ids), isNull(wordbookWords.archivedAt)))
  const wordIds = [...new Set(memberships.map((membership) => membership.wordId))]
  const revisions =
    wordIds.length === 0
      ? []
      : await db
          .select({
            wordId: wordRevisions.wordId,
            purposeId: wordRevisions.purposeId,
            themeId: wordRevisions.themeId,
            status: wordRevisions.status,
            updatedAt: wordRevisions.updatedAt,
          })
          .from(wordRevisions)
          .where(inArray(wordRevisions.wordId, wordIds))
          .orderBy(desc(wordRevisions.revisionNumber))
  const latestByWord = new Map<string, (typeof revisions)[number]>()
  for (const revision of revisions) {
    const key = `${revision.wordId}:${revision.purposeId}:${revision.themeId}`
    if (!latestByWord.has(key)) latestByWord.set(key, revision)
  }
  // Generation and review are independent: approved content can be regenerated.
  // Count each word/purpose once, including retries whose generationBatchId is null.
  // Any active run wins; otherwise only the latest attempt determines failure.
  const currentRuns = wordIds.length
    ? await db
        .selectDistinctOn(
          [
            generationRuns.wordId,
            generationBatchPurposes.purposeId,
            generationBatchPurposes.themeId,
          ],
          {
            wordId: generationRuns.wordId,
            purposeId: generationBatchPurposes.purposeId,
            themeId: generationBatchPurposes.themeId,
            status: generationRuns.status,
          },
        )
        .from(generationRuns)
        .innerJoin(
          generationBatchPurposes,
          eq(generationBatchPurposes.id, generationRuns.batchPurposeId),
        )
        .where(
          and(
            inArray(generationRuns.wordId, wordIds),
            inArray(generationBatchPurposes.purposeId, [
              ...new Set(rows.map(({ wordbook }) => wordbook.purposeId)),
            ]),
          ),
        )
        .orderBy(
          generationRuns.wordId,
          generationBatchPurposes.purposeId,
          generationBatchPurposes.themeId,
          desc(sql`${generationRuns.status} in ('pending', 'running')`),
          desc(generationRuns.createdAt),
          desc(generationRuns.id),
        )
    : []
  const runByWord = new Map(
    currentRuns.map((run) => [`${run.wordId}:${run.purposeId}:${run.themeId}`, run]),
  )
  const membersByBook = new Map<string, string[]>()
  for (const member of memberships) {
    const items = membersByBook.get(member.wordbookId) ?? []
    items.push(member.wordId)
    membersByBook.set(member.wordbookId, items)
  }
  return {
    items: rows.map(({ wordbook: row, purposeCode, purposeName, themeName }) => {
      const statusCounts: WordbookStatusCounts = {
        notStarted: 0,
        running: 0,
        failed: 0,
        draft: 0,
        inReview: 0,
        approved: 0,
      }
      let lastRunAt: Date | null = null
      const memberIds = membersByBook.get(row.id) ?? []
      for (const wordId of memberIds) {
        const run = runByWord.get(`${wordId}:${row.purposeId}:${row.themeId}`)
        if (run?.status === 'pending' || run?.status === 'running') statusCounts.running += 1
        if (run?.status === 'failed') statusCounts.failed += 1
        const revision = latestByWord.get(`${wordId}:${row.purposeId}:${row.themeId}`)
        if (!revision) statusCounts.notStarted += 1
        else {
          if (revision.status === 'draft') statusCounts.draft += 1
          if (revision.status === 'in_review') statusCounts.inReview += 1
          if (revision.status === 'approved') statusCounts.approved += 1
          if (!lastRunAt || revision.updatedAt > lastRunAt) lastRunAt = revision.updatedAt
        }
      }
      const coverPresetKey = wordbookCoverPresetKeySchema.parse(row.coverPresetKey)
      return {
        ...row,
        coverPresetKey,
        cover: getWordbookCover({
          wordbookId: row.id,
          coverPresetKey,
          name: row.name,
          titleEn: row.titleEn,
        }),
        purposeCode,
        purposeName,
        themeName,
        scenes: themeOptions.find((theme) => theme.id === row.themeId)?.scenes ?? [],
        memberCount: memberIds.length,
        publishedVersion: publishedVersionByBook.get(row.id) ?? null,
        archiveBlock: archiveBlocks.get(row.id) ?? null,
        lastRunAt,
        statusCounts,
      }
    }),
    total,
    page,
    pageSize: input.all ? total : pageSize,
  }
}

export async function createWordbook(rawInput: unknown, actor: ContentActor) {
  assertContentPermission(actor, 'create', '创建词本')
  const parsed = createWordbookSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailed(parsed.error)
  const coverPresetKey = pickRandomWordbookCoverPresetKey()
  const input = parsed.data
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await db.transaction(async (tx) => {
        const purpose =
          'purposeId' in input
            ? await lockLearningPurposeForNewUse(input.purposeId, tx)
            : await ensureLearningPurpose(input.newPurposeName, tx)
        if (!purpose) {
          throw new ContentServiceError('请检查表单输入', 'VALIDATION_FAILED', {
            purposeId: ['学习用途不存在'],
          })
        }
        await lockThemeForNewUse(input.themeId, actor, tx)
        const code = `wb-${purpose.code}-${randomUUID()}`
        const [row] = await tx
          .insert(wordbooks)
          .values({
            code,
            name: input.name,
            titleEn: input.titleEn,
            purposeId: purpose.id,
            themeId: input.themeId,
            description: input.description || null,
            coverPresetKey,
            createdByAdminUserId: actor.adminUserId,
          })
          .returning({ id: wordbooks.id })
        if (!row) throw new ContentServiceError('创建词本失败', 'INVALID_STATE')
        await appendAuditLog(
          actor,
          {
            action: 'wordbook.created',
            targetType: 'wordbook',
            targetId: row.id,
            metadata: { code, purposeCode: purpose.code, coverPresetKey },
          },
          tx,
        )
        return { wordbookId: row.id, code }
      })
    } catch (error) {
      if (!isUniqueViolation(error)) throw error
    }
  }
  throw new ContentServiceError('创建词本时遇到冲突，请重试', 'CONFLICT')
}

export async function updateWordbook(
  wordbookId: string,
  rawInput: unknown,
  actor: ContentActor,
  access?: { tier: 'free' | 'paid'; pricing?: { tierId: string | null; revision: number | null } },
) {
  assertContentPermission(actor, 'update', '修改词本')
  const parsed = updateWordbookSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailed(parsed.error)
  return db.transaction(async (tx) => {
    const wordbook = await lockWordbook(tx, wordbookId)
    if (
      parsed.data.coverPresetKey !== undefined &&
      parsed.data.expectedCoverPresetKey !== wordbook.coverPresetKey
    ) {
      throw new ContentServiceError('封面已被其他人修改，请刷新页面后重试', 'CONFLICT', {
        coverPresetKey: ['封面已更新，请刷新页面后重新选择'],
      })
    }
    const coverPresetKey = parsed.data.coverPresetKey ?? wordbook.coverPresetKey
    const now = new Date()
    await tx
      .update(wordbooks)
      .set({
        name: parsed.data.name,
        titleEn: parsed.data.titleEn,
        description: parsed.data.description || null,
        coverPresetKey,
        updatedAt: now,
      })
      .where(eq(wordbooks.id, wordbookId))
    await appendAuditLog(
      actor,
      {
        action: 'wordbook.updated',
        targetType: 'wordbook',
        targetId: wordbookId,
        metadata: { code: wordbook.code, previousName: wordbook.name },
      },
      tx,
    )
    if (coverPresetKey !== wordbook.coverPresetKey) {
      await appendAuditLog(
        actor,
        {
          action: 'wordbook.cover_changed',
          targetType: 'wordbook',
          targetId: wordbookId,
          metadata: { previousCoverPresetKey: wordbook.coverPresetKey, coverPresetKey },
        },
        tx,
      )
    }
    if (access)
      await createWordbookEntitlementService().setWordbookAccessTier(
        actor,
        wordbookId,
        access.tier,
        access.pricing,
        tx,
      )
    return { updatedAt: now }
  })
}

/** Why a wordbook cannot be archived; archiving keeps learners' published content untouched. */
export type WordbookArchiveBlock = 'published' | 'release_draft'

const archiveBlockMessages: Record<WordbookArchiveBlock, string> = {
  published: '已经发布过的词本不能归档',
  release_draft: '请先废弃当前发布草稿',
}

/** A wordbook ever activated in any environment, or with an open release draft, stays active. */
async function getWordbookArchiveBlocks(
  executor: typeof db | DbTransaction,
  wordbookIds: readonly string[],
): Promise<Map<string, WordbookArchiveBlock>> {
  if (wordbookIds.length === 0) return new Map()
  const releases = await executor
    .select({
      wordbookId: wordbookReleases.wordbookId,
      status: wordbookReleases.status,
      discardedAt: wordbookReleases.discardedAt,
      activatedAt: wordbookReleases.activatedAt,
    })
    .from(wordbookReleases)
    .where(inArray(wordbookReleases.wordbookId, [...wordbookIds]))
  const blocks = new Map<string, WordbookArchiveBlock>()
  for (const release of releases) {
    if (release.activatedAt) blocks.set(release.wordbookId, 'published')
    else if (
      release.status === 'draft' &&
      !release.discardedAt &&
      !blocks.has(release.wordbookId)
    ) {
      blocks.set(release.wordbookId, 'release_draft')
    }
  }
  return blocks
}

const bulkWordbookIdsSchema = z
  .array(z.uuid('词本不存在'))
  .min(1, '至少选择一本词本')
  .max(200, '一次最多处理 200 本词本')
  .refine((ids) => new Set(ids).size === ids.length, '请求包含重复词本')

/**
 * Archives or restores wordbooks all together or not at all. Books already in the target state
 * are skipped; each changed book gets its own audit entry, as when changed one at a time.
 */
export async function setWordbooksArchived(
  rawWordbookIds: unknown,
  archived: boolean,
  actor: ContentActor,
): Promise<{ changedCount: number; skippedCount: number }> {
  assertContentPermission(actor, 'update', archived ? '归档词本' : '恢复词本')
  const parsed = bulkWordbookIdsSchema.safeParse(rawWordbookIds)
  if (!parsed.success) {
    throw new ContentServiceError(
      parsed.error.issues[0]?.message ?? '请检查所选词本',
      'VALIDATION_FAILED',
    )
  }
  // A stable lock order keeps two overlapping bulk calls from deadlocking.
  const wordbookIds = [...parsed.data].sort()
  return db.transaction(async (tx) => {
    const locked = []
    for (const wordbookId of wordbookIds) locked.push(await lockWordbook(tx, wordbookId))
    const targets = locked.filter((wordbook) => Boolean(wordbook.archivedAt) !== archived)
    if (archived && targets.length > 0) {
      const blocks = await getWordbookArchiveBlocks(
        tx,
        targets.map((wordbook) => wordbook.id),
      )
      const blocked = targets.find((wordbook) => blocks.has(wordbook.id))
      const block = blocked ? blocks.get(blocked.id) : undefined
      if (blocked && block) {
        throw new ContentServiceError(
          wordbookIds.length === 1
            ? archiveBlockMessages[block]
            : `${blocked.name}：${archiveBlockMessages[block]}`,
          'INVALID_STATE',
        )
      }
    }
    if (archived) await clearWordbookTierAssignments(tx, actor, wordbookIds)
    if (targets.length > 0) {
      const now = new Date()
      await tx
        .update(wordbooks)
        .set({ archivedAt: archived ? now : null, updatedAt: now })
        .where(
          inArray(
            wordbooks.id,
            targets.map((wordbook) => wordbook.id),
          ),
        )
      for (const wordbook of targets) {
        await appendAuditLog(
          actor,
          {
            action: archived ? 'wordbook.archived' : 'wordbook.restored',
            targetType: 'wordbook',
            targetId: wordbook.id,
          },
          tx,
        )
      }
    }
    return { changedCount: targets.length, skippedCount: locked.length - targets.length }
  })
}

export async function setWordbookArchived(
  wordbookId: string,
  archived: boolean,
  actor: ContentActor,
) {
  const result = await setWordbooksArchived([wordbookId], archived, actor)
  return { changed: result.changedCount > 0 }
}

export type WordbookMemberDto = {
  id: string
  wordId: string
  lemma: string
  position: number
  archivedAt: Date | null
  latestRevision: {
    id: string
    revisionNumber: number
    status: 'draft' | 'in_review' | 'approved'
    hasGeneratedContent: boolean
  } | null
  reviewBlockReason:
    | 'wordbook_archived'
    | 'member_archived'
    | 'word_archived'
    | 'no_revision'
    | 'not_draft'
    | 'no_generated_content'
    | null
  createdAt: Date
  updatedAt: Date
}

export type WordbookDetailDto = {
  id: string
  code: string
  name: string
  titleEn: string | null
  coverPresetKey: WordbookCoverPresetKey
  cover: WordbookCoverDto
  description: string | null
  purposeId: string
  purposeCode: string
  purposeName: string
  themeId: string
  themeName: string
  scenes: string[]
  accessTier: 'free' | 'paid'
  archivedAt: Date | null
  /** Set when archiving would be refused; restoring is never blocked. */
  archiveBlock: WordbookArchiveBlock | null
  createdAt: Date
  updatedAt: Date
  members: WordbookMemberDto[]
  memberTotal: number
  memberPage: number
  memberPageSize: number
}

export async function getWordbookDetail(
  wordbookId: string,
  input: {
    memberQuery?: string
    memberArchived?: MemberArchivedFilter
    memberPage?: number
    /** Restricts the list to these words, e.g. the members awaiting review. */
    memberWordIds?: readonly string[]
  } = {},
  actor: ContentActor,
): Promise<WordbookDetailDto | null> {
  assertContentPermission(actor, 'read', '查看词本')
  const [wordbook] = await db.select().from(wordbooks).where(eq(wordbooks.id, wordbookId)).limit(1)
  if (!wordbook) return null
  const [purpose] = await db
    .select({ code: learningPurposes.code, name: learningPurposes.name })
    .from(learningPurposes)
    .where(eq(learningPurposes.id, wordbook.purposeId))
    .limit(1)
  if (!purpose) throw new ContentServiceError('词本学习用途不存在', 'INVALID_STATE')
  const theme = await getContentTheme(wordbook.themeId, actor)
  if (!theme) throw new ContentServiceError('词本内容主题不存在', 'INVALID_STATE')
  const memberWhere = and(
    eq(wordbookWords.wordbookId, wordbookId),
    wordSearchCondition(input.memberQuery),
    archivedCondition(wordbookWords.archivedAt, input.memberArchived),
    input.memberWordIds
      ? input.memberWordIds.length > 0
        ? inArray(wordbookWords.wordId, [...input.memberWordIds])
        : sql`false`
      : undefined,
  )
  const [totalRow] = await db
    .select({ value: count() })
    .from(wordbookWords)
    .innerJoin(words, eq(words.id, wordbookWords.wordId))
    .where(memberWhere)
  const memberTotal = totalRow?.value ?? 0
  const totalPages = Math.max(Math.ceil(memberTotal / WORDBOOK_MEMBER_PAGE_SIZE), 1)
  const memberPage = Math.min(Math.max(Math.trunc(input.memberPage ?? 1), 1), totalPages)
  const memberRows = await db
    .select({
      id: wordbookWords.id,
      wordId: words.id,
      lemma: words.lemma,
      position: wordbookWords.position,
      archivedAt: wordbookWords.archivedAt,
      wordArchivedAt: words.archivedAt,
      createdAt: wordbookWords.createdAt,
      updatedAt: wordbookWords.updatedAt,
    })
    .from(wordbookWords)
    .innerJoin(words, eq(words.id, wordbookWords.wordId))
    .where(memberWhere)
    .orderBy(asc(wordbookWords.position), asc(words.normalizedLemma))
    .limit(WORDBOOK_MEMBER_PAGE_SIZE)
    .offset((memberPage - 1) * WORDBOOK_MEMBER_PAGE_SIZE)
  const wordIds = memberRows.map((member) => member.wordId)
  const revisions =
    wordIds.length === 0
      ? []
      : await db
          .select({
            id: wordRevisions.id,
            wordId: wordRevisions.wordId,
            revisionNumber: wordRevisions.revisionNumber,
            status: wordRevisions.status,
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
  const latestByWord = new Map<string, (typeof revisions)[number]>()
  for (const revision of revisions) {
    if (!latestByWord.has(revision.wordId)) latestByWord.set(revision.wordId, revision)
  }
  const latestRevisionIds = [...latestByWord.values()].map((revision) => revision.id)
  const readiness = await getRevisionSubmissionReadiness(latestRevisionIds, actor)
  const members: WordbookMemberDto[] = memberRows.map((member) => {
    const revision = latestByWord.get(member.wordId) ?? null
    const generated = revision ? readiness.get(revision.id) : undefined
    const latestRevision = revision
      ? {
          id: revision.id,
          revisionNumber: revision.revisionNumber,
          status: revision.status,
          hasGeneratedContent: generated?.hasGeneratedContent ?? false,
        }
      : null
    const reviewBlockReason = wordbook.archivedAt
      ? ('wordbook_archived' as const)
      : member.archivedAt
        ? ('member_archived' as const)
        : member.wordArchivedAt
          ? ('word_archived' as const)
          : !revision
            ? ('no_revision' as const)
            : revision.status !== 'draft'
              ? ('not_draft' as const)
              : !generated?.hasGeneratedContent
                ? ('no_generated_content' as const)
                : null
    return { ...member, latestRevision, reviewBlockReason }
  })
  const coverPresetKey = wordbookCoverPresetKeySchema.parse(wordbook.coverPresetKey)
  return {
    ...wordbook,
    coverPresetKey,
    cover: getWordbookCover({
      wordbookId: wordbook.id,
      coverPresetKey,
      name: wordbook.name,
      titleEn: wordbook.titleEn,
    }),
    purposeCode: purpose.code,
    purposeName: purpose.name,
    themeId: theme.id,
    themeName: theme.name,
    scenes: theme.scope.scenes,
    archiveBlock: (await getWordbookArchiveBlocks(db, [wordbook.id])).get(wordbook.id) ?? null,
    members,
    memberTotal,
    memberPage,
    memberPageSize: WORDBOOK_MEMBER_PAGE_SIZE,
  }
}

export type WordbookCandidateWordDto = {
  id: string
  lemma: string
  /** `archived` marks a word that was removed from this wordbook earlier. */
  membership: 'archived' | null
  /**
   * Latest version in this wordbook's purpose and theme, shared by every wordbook of that scope;
   * null when the word still needs content for it. Other purposes or themes never count here.
   */
  latest: {
    revisionId: string
    revisionNumber: number
    status: 'draft' | 'in_review' | 'approved'
  } | null
}

/**
 * Whether text generation or audio for the wordbook's current members is still queued or running in
 * the wordbook's own purpose and theme; the detail page refreshes itself only while this holds.
 */
export async function hasActiveWordbookMemberWork(
  wordbookId: string,
  actor: ContentActor,
): Promise<boolean> {
  assertContentPermission(actor, 'read', '查看词本')
  const [wordbook] = await db
    .select({ purposeId: wordbooks.purposeId, themeId: wordbooks.themeId })
    .from(wordbooks)
    .where(eq(wordbooks.id, wordbookId))
    .limit(1)
  if (!wordbook) return false
  const memberWordIds = db
    .select({ wordId: wordbookWords.wordId })
    .from(wordbookWords)
    .where(and(eq(wordbookWords.wordbookId, wordbookId), isNull(wordbookWords.archivedAt)))
  const [[generation], [audio]] = await Promise.all([
    db
      .select({ id: generationRuns.id })
      .from(generationRuns)
      .innerJoin(
        generationBatchPurposes,
        eq(generationBatchPurposes.id, generationRuns.batchPurposeId),
      )
      .where(
        and(
          inArray(generationRuns.status, ['pending', 'running']),
          inArray(generationRuns.wordId, memberWordIds),
          eq(generationBatchPurposes.purposeId, wordbook.purposeId),
          eq(generationBatchPurposes.themeId, wordbook.themeId),
        ),
      )
      .limit(1),
    db
      .select({ id: ttsJobItems.id })
      .from(ttsJobItems)
      .innerJoin(ttsJobs, eq(ttsJobs.id, ttsJobItems.ttsJobId))
      .innerJoin(wordRevisions, eq(wordRevisions.id, ttsJobItems.wordRevisionId))
      .where(
        and(
          inArray(ttsJobs.status, ['pending', 'running']),
          inArray(wordRevisions.wordId, memberWordIds),
          eq(wordRevisions.purposeId, wordbook.purposeId),
          eq(wordRevisions.themeId, wordbook.themeId),
        ),
      )
      .limit(1),
  ])
  return Boolean(generation || audio)
}

/** Page companion to the generation preview: only checks active audio, in one query. */
export async function hasActiveWordbookMemberAudioWork(
  wordbookId: string,
  actor: ContentActor,
): Promise<boolean> {
  assertContentPermission(actor, 'read', '查看词本')
  const [audio] = await db
    .select({ id: ttsJobItems.id })
    .from(ttsJobItems)
    .innerJoin(ttsJobs, eq(ttsJobs.id, ttsJobItems.ttsJobId))
    .innerJoin(wordRevisions, eq(wordRevisions.id, ttsJobItems.wordRevisionId))
    .innerJoin(
      wordbooks,
      and(
        eq(wordbooks.id, wordbookId),
        eq(wordbooks.purposeId, wordRevisions.purposeId),
        eq(wordbooks.themeId, wordRevisions.themeId),
      ),
    )
    .innerJoin(
      wordbookWords,
      and(
        eq(wordbookWords.wordbookId, wordbooks.id),
        eq(wordbookWords.wordId, wordRevisions.wordId),
        isNull(wordbookWords.archivedAt),
      ),
    )
    .where(inArray(ttsJobs.status, ['pending', 'running']))
    .limit(1)
  return Boolean(audio)
}

const WORDBOOK_CANDIDATE_PAGE_SIZE = 20

/** Words that can join the wordbook: never added, or removed earlier. Current members are only counted. */
export async function searchWordbookMemberCandidates(
  wordbookId: string,
  input: { query?: string; page?: number },
  actor: ContentActor,
): Promise<{
  items: WordbookCandidateWordDto[]
  total: number
  page: number
  pageSize: number
  /** Search matches that already belong to the wordbook; zero without a search. */
  inWordbookCount: number
}> {
  assertContentPermission(actor, 'read', '搜索词条')
  const [wordbook] = await db
    .select({ id: wordbooks.id, purposeId: wordbooks.purposeId, themeId: wordbooks.themeId })
    .from(wordbooks)
    .where(eq(wordbooks.id, wordbookId))
    .limit(1)
  if (!wordbook) throw new ContentServiceError('词本不存在', 'NOT_FOUND')
  const normalizedQuery = input.query?.trim() ?? ''
  const membership = and(
    eq(wordbookWords.wordId, words.id),
    eq(wordbookWords.wordbookId, wordbookId),
  )
  const matches = and(
    isNull(words.archivedAt),
    normalizedQuery ? ilike(words.lemma, `%${escapeLike(normalizedQuery)}%`) : undefined,
  )
  const addable = and(matches, or(isNull(wordbookWords.id), isNotNull(wordbookWords.archivedAt)))
  const countMatches = (where: typeof matches) =>
    db.select({ value: count() }).from(words).leftJoin(wordbookWords, membership).where(where)
  const [[totalRow], [inWordbookRow]] = await Promise.all([
    countMatches(addable),
    normalizedQuery
      ? countMatches(and(matches, isNotNull(wordbookWords.id), isNull(wordbookWords.archivedAt)))
      : [{ value: 0 }],
  ])
  const total = totalRow?.value ?? 0
  const pageSize = WORDBOOK_CANDIDATE_PAGE_SIZE
  const page = Math.min(
    Math.max(Math.trunc(input.page ?? 1), 1),
    Math.max(Math.ceil(total / pageSize), 1),
  )
  const candidates = await db
    .select({
      id: words.id,
      lemma: words.lemma,
      membershipId: wordbookWords.id,
    })
    .from(words)
    .leftJoin(wordbookWords, membership)
    .where(addable)
    .orderBy(asc(words.normalizedLemma), asc(words.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize)
  const revisions = candidates.length
    ? await db
        .select({
          id: wordRevisions.id,
          wordId: wordRevisions.wordId,
          revisionNumber: wordRevisions.revisionNumber,
          status: wordRevisions.status,
        })
        .from(wordRevisions)
        .where(
          and(
            inArray(
              wordRevisions.wordId,
              candidates.map((candidate) => candidate.id),
            ),
            eq(wordRevisions.purposeId, wordbook.purposeId),
            eq(wordRevisions.themeId, wordbook.themeId),
          ),
        )
        .orderBy(desc(wordRevisions.revisionNumber))
    : []
  const latestByWord = new Map<string, (typeof revisions)[number]>()
  for (const revision of revisions) {
    if (!latestByWord.has(revision.wordId)) latestByWord.set(revision.wordId, revision)
  }
  return {
    items: candidates.map((candidate) => {
      const latest = latestByWord.get(candidate.id)
      return {
        id: candidate.id,
        lemma: candidate.lemma,
        membership: candidate.membershipId ? ('archived' as const) : null,
        latest: latest
          ? { revisionId: latest.id, revisionNumber: latest.revisionNumber, status: latest.status }
          : null,
      }
    }),
    total,
    page,
    pageSize,
    inWordbookCount: inWordbookRow?.value ?? 0,
  }
}

function ensureUniqueIds(ids: string[], fieldName: string): void {
  if (new Set(ids).size !== ids.length) {
    throw new ContentServiceError('请求包含重复成员', 'VALIDATION_FAILED', {
      [fieldName]: ['不能重复选择同一个成员'],
    })
  }
}

export async function addWordbookMembers(
  wordbookId: string,
  rawInput: unknown,
  actor: ContentActor,
): Promise<{
  createdMembershipIds: string[]
  restoredMembershipIds: string[]
  reusedMembershipIds: string[]
}> {
  assertContentPermission(actor, 'update', '添加词本成员')
  const parsed = batchMemberSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailed(parsed.error)
  ensureUniqueIds(parsed.data.wordIds, 'wordIds')
  return db.transaction(async (tx) => {
    const eligible = await tx
      .select({ wordId: words.id })
      .from(words)
      .where(and(inArray(words.id, parsed.data.wordIds), isNull(words.archivedAt)))
    const eligibleIds = new Set(eligible.map((row) => row.wordId))
    if (eligibleIds.size !== parsed.data.wordIds.length) {
      throw new ContentServiceError('部分词条不符合词本要求', 'VALIDATION_FAILED')
    }
    return addWordbookMembersWithTransaction(tx, wordbookId, parsed.data.wordIds, actor)
  })
}

/**
 * Adds words to a wordbook inside the caller's transaction: new members go to the end in
 * random order, removed members come back (ADR 0056), current members are left as they are.
 */
export async function addWordbookMembersWithTransaction(
  tx: DbTransaction,
  wordbookId: string,
  wordIds: string[],
  actor: ContentActor,
) {
  const wordbook = await lockWordbook(tx, wordbookId)
  if (wordbook.archivedAt) throw new ContentServiceError('已归档词本不能新增成员', 'INVALID_STATE')
  await lockThemeForExistingContent(wordbook.themeId, actor, tx)
  const existing = await tx
    .select({
      id: wordbookWords.id,
      wordId: wordbookWords.wordId,
      archivedAt: wordbookWords.archivedAt,
    })
    .from(wordbookWords)
    .where(and(eq(wordbookWords.wordbookId, wordbookId), inArray(wordbookWords.wordId, wordIds)))
  const restored = existing.filter((membership) => membership.archivedAt)
  if (restored.length > 0) {
    const now = new Date()
    await tx
      .update(wordbookWords)
      .set({ archivedAt: null, updatedAt: now })
      .where(
        inArray(
          wordbookWords.id,
          restored.map((membership) => membership.id),
        ),
      )
    for (const membership of restored) {
      await appendAuditLog(
        actor,
        {
          action: 'wordbook_member.restored',
          targetType: 'wordbook_member',
          targetId: membership.id,
          metadata: { wordbookId, wordId: membership.wordId },
        },
        tx,
      )
    }
  }
  const existingByWord = new Map(existing.map((membership) => [membership.wordId, membership]))
  const newWordIds = shuffleMemberWordIds(wordIds.filter((wordId) => !existingByWord.has(wordId)))
  const [lastPosition] = await tx
    .select({ value: sql<number>`coalesce(max(${wordbookWords.position}), 0)::int` })
    .from(wordbookWords)
    .where(eq(wordbookWords.wordbookId, wordbookId))
  const created =
    newWordIds.length === 0
      ? []
      : await tx
          .insert(wordbookWords)
          .values(
            newWordIds.map((wordId, index) => ({
              wordbookId,
              wordId,
              position: (lastPosition?.value ?? 0) + index + 1,
              createdByAdminUserId: actor.adminUserId,
            })),
          )
          .returning({ id: wordbookWords.id })
  if (created.length > 0 || restored.length > 0) {
    await tx.update(wordbooks).set({ updatedAt: new Date() }).where(eq(wordbooks.id, wordbookId))
  }
  if (created.length > 0) {
    await appendAuditLog(
      actor,
      {
        action: 'wordbook_members.added',
        targetType: 'wordbook',
        targetId: wordbookId,
        metadata: { wordIds: newWordIds, membershipIds: created.map((row) => row.id) },
      },
      tx,
    )
  }
  return {
    createdMembershipIds: created.map((row) => row.id),
    restoredMembershipIds: restored.map((row) => row.id),
    reusedMembershipIds: existing.filter((row) => !row.archivedAt).map((row) => row.id),
  }
}

async function loadMembershipForChange(
  tx: DbTransaction,
  wordbookId: string,
  membershipId: string,
) {
  const [membership] = await tx
    .select({
      id: wordbookWords.id,
      wordId: wordbookWords.wordId,
      archivedAt: wordbookWords.archivedAt,
      wordArchivedAt: words.archivedAt,
    })
    .from(wordbookWords)
    .innerJoin(words, eq(words.id, wordbookWords.wordId))
    .where(and(eq(wordbookWords.id, membershipId), eq(wordbookWords.wordbookId, wordbookId)))
    .limit(1)
  if (!membership) throw new ContentServiceError('词本成员不存在', 'NOT_FOUND')
  return membership
}

export async function setWordbookMemberArchived(
  wordbookId: string,
  membershipId: string,
  archived: boolean,
  actor: ContentActor,
) {
  assertContentPermission(actor, 'update', archived ? '移除词本成员' : '恢复词本成员')
  return db.transaction(async (tx) => {
    const wordbook = await lockWordbook(tx, wordbookId)
    const membership = await loadMembershipForChange(tx, wordbookId, membershipId)
    if (Boolean(membership.archivedAt) === archived) return { changed: false }
    if (!archived) {
      await lockThemeForExistingContent(wordbook.themeId, actor, tx)
      if (wordbook.archivedAt || membership.wordArchivedAt) {
        throw new ContentServiceError('词本或词条已归档，不能恢复成员', 'INVALID_STATE')
      }
    }
    const now = new Date()
    await tx
      .update(wordbookWords)
      .set({ archivedAt: archived ? now : null, updatedAt: now })
      .where(eq(wordbookWords.id, membershipId))
    await tx.update(wordbooks).set({ updatedAt: now }).where(eq(wordbooks.id, wordbookId))
    await appendAuditLog(
      actor,
      {
        action: archived ? 'wordbook_member.removed' : 'wordbook_member.restored',
        targetType: 'wordbook_member',
        targetId: membershipId,
        metadata: { wordbookId, wordId: membership.wordId },
      },
      tx,
    )
    return { changed: true }
  })
}
