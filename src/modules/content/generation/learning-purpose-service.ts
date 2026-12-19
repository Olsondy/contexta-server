import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { db } from '@/db/client'
import {
  contentThemes,
  learningPurposes,
  wordbooks,
  wordbookWords,
  wordRevisions,
} from '@/db/schema'
import { appendAuditLog, type DbHandle, type DbTransaction } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import { escapeLike } from '@/modules/content/word-rules'
import { learningPurposeNameSchema } from './learning-purpose'
import { resolveLearningPurpose } from './learning-purpose-resolver'

export async function findLearningPurpose(name: string, handle: DbHandle = db) {
  const purpose = resolveLearningPurpose(name)
  const [existing] = await handle
    .select({
      id: learningPurposes.id,
      code: learningPurposes.code,
      name: learningPurposes.name,
      archivedAt: learningPurposes.archivedAt,
    })
    .from(learningPurposes)
    .where(eq(learningPurposes.normalizedName, purpose.normalizedName))
    .limit(1)
  return existing ?? null
}

export async function ensureLearningPurpose(name: string, tx: DbTransaction) {
  const resolved = resolveLearningPurpose(name)
  await lockPurposeName(resolved.normalizedName, tx)
  const existing = await findLearningPurpose(name, tx)
  if (existing) {
    const locked = await lockLearningPurposeForNewUse(existing.id, tx)
    if (locked.normalizedName !== resolved.normalizedName)
      throw new ContentServiceError('学习用途名称已变化，请重试', 'CONFLICT')
    return locked
  }
  const codes = await tx.select({ code: learningPurposes.code }).from(learningPurposes)
  const purpose = resolveLearningPurpose(name, new Set(codes.map((row) => row.code)))
  const [inserted] = await tx
    .insert(learningPurposes)
    .values(purpose)
    .onConflictDoNothing({ target: learningPurposes.normalizedName })
    .returning({ id: learningPurposes.id })
  if (inserted) return { ...purpose, id: inserted.id }
  throw new ContentServiceError('学习用途创建冲突，请重试', 'CONFLICT')
}

function assertPurposePermission(actor: ContentActor, permission: 'read' | 'update') {
  if (!hasAdminPermission(actor.role, { content: [permission] }))
    throw new ContentServiceError('当前角色无权操作学习用途', 'INSUFFICIENT_PERMISSION')
}

async function lockPurposeName(normalizedName: string, tx: DbTransaction) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`learning-purpose:${normalizedName}`}, 0))`,
  )
}

export async function lockLearningPurposeForNewUse(purposeId: string, tx: DbTransaction) {
  const [purpose] = await tx
    .select()
    .from(learningPurposes)
    .where(eq(learningPurposes.id, purposeId))
    .for('share')
  if (!purpose) throw new ContentServiceError('学习用途不存在', 'NOT_FOUND')
  if (purpose.archivedAt) throw new ContentServiceError('学习用途已归档', 'INVALID_STATE')
  return purpose
}

export async function renameLearningPurpose(purposeId: string, name: string, actor: ContentActor) {
  assertPurposePermission(actor, 'update')
  const parsed = learningPurposeNameSchema.safeParse(name.normalize('NFKC'))
  if (!parsed.success)
    throw new ContentServiceError('请检查学习用途名称', 'VALIDATION_FAILED', {
      name: parsed.error.issues.map((issue) => issue.message),
    })
  const resolved = resolveLearningPurpose(parsed.data)
  return db.transaction(async (tx) => {
    await lockPurposeName(resolved.normalizedName, tx)
    const [purpose] = await tx
      .select()
      .from(learningPurposes)
      .where(eq(learningPurposes.id, purposeId))
      .for('update')
    if (!purpose) throw new ContentServiceError('学习用途不存在', 'NOT_FOUND')
    if (purpose.archivedAt)
      throw new ContentServiceError('学习用途已归档，请先恢复', 'INVALID_STATE')
    const holder = await findLearningPurpose(parsed.data, tx)
    if (holder && holder.id !== purposeId)
      throw new ContentServiceError('已有同名学习用途', 'CONFLICT', { name: ['已有同名学习用途'] })
    await tx
      .update(learningPurposes)
      .set({ name: resolved.name, normalizedName: resolved.normalizedName, updatedAt: new Date() })
      .where(eq(learningPurposes.id, purposeId))
    await appendAuditLog(
      actor,
      {
        action: 'learning_purpose.renamed',
        targetType: 'learning_purpose',
        targetId: purposeId,
        metadata: { previousName: purpose.name, name: resolved.name },
      },
      tx,
    )
  })
}

export async function setLearningPurposeArchived(
  purposeId: string,
  archived: boolean,
  actor: ContentActor,
) {
  assertPurposePermission(actor, 'update')
  return db.transaction(async (tx) => {
    const [purpose] = await tx
      .select()
      .from(learningPurposes)
      .where(eq(learningPurposes.id, purposeId))
      .for('update')
    if (!purpose) throw new ContentServiceError('学习用途不存在', 'NOT_FOUND')
    if (Boolean(purpose.archivedAt) === archived) return
    await tx
      .update(learningPurposes)
      .set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() })
      .where(eq(learningPurposes.id, purposeId))
    await appendAuditLog(
      actor,
      {
        action: archived ? 'learning_purpose.archived' : 'learning_purpose.restored',
        targetType: 'learning_purpose',
        targetId: purposeId,
      },
      tx,
    )
  })
}

export async function listLearningPurposesForAdmin(
  input: { query?: string; archived: 'active' | 'archived' | 'all' },
  actor: ContentActor,
) {
  assertPurposePermission(actor, 'read')
  const purposes = await db
    .select({
      id: learningPurposes.id,
      name: learningPurposes.name,
      archivedAt: learningPurposes.archivedAt,
      createdAt: learningPurposes.createdAt,
    })
    .from(learningPurposes)
    .where(
      and(
        input.query?.trim()
          ? ilike(learningPurposes.name, `%${escapeLike(input.query.trim())}%`)
          : undefined,
        input.archived === 'all'
          ? undefined
          : input.archived === 'archived'
            ? isNotNull(learningPurposes.archivedAt)
            : isNull(learningPurposes.archivedAt),
      ),
    )
    .orderBy(desc(learningPurposes.createdAt), learningPurposes.id)
  const books = await db
    .select({
      id: wordbooks.id,
      name: wordbooks.name,
      purposeId: wordbooks.purposeId,
      themeId: contentThemes.id,
      themeName: contentThemes.name,
    })
    .from(wordbooks)
    .innerJoin(contentThemes, eq(contentThemes.id, wordbooks.themeId))
    .where(isNull(wordbooks.archivedAt))
    .orderBy(wordbooks.createdAt, wordbooks.id)
  const byPurpose = new Map<string, typeof books>()
  for (const book of books) {
    const group = byPurpose.get(book.purposeId) ?? []
    group.push(book)
    byPurpose.set(book.purposeId, group)
  }
  return purposes.map((purpose) => {
    const related = byPurpose.get(purpose.id) ?? []
    return {
      ...purpose,
      themes: [
        ...new Map(
          related.map((book) => [book.themeId, { id: book.themeId, name: book.themeName }]),
        ).values(),
      ],
      wordbooks: related.map(({ id, name, themeName }) => ({ id, name, themeName })),
    }
  })
}

/** Words whose latest revision in this purpose's version line is approved and can be reused. */
export async function findReusableWordIds(
  purposeId: string,
  wordIds: readonly string[],
  handle: DbHandle = db,
  themeId?: string,
) {
  if (!themeId || wordIds.length === 0) return []
  const revisions = await handle
    .select({ wordId: wordRevisions.wordId, status: wordRevisions.status })
    .from(wordRevisions)
    .where(
      and(
        eq(wordRevisions.purposeId, purposeId),
        eq(wordRevisions.themeId, themeId),
        inArray(wordRevisions.wordId, [...wordIds]),
      ),
    )
    .orderBy(desc(wordRevisions.revisionNumber))
  const latestStatus = new Map<string, string>()
  for (const revision of revisions) {
    if (!latestStatus.has(revision.wordId)) latestStatus.set(revision.wordId, revision.status)
  }
  return wordIds.filter((wordId) => latestStatus.get(wordId) === 'approved')
}

/**
 * The wordbook a new scheme should join instead of creating another one (ADR 0065): the only
 * active wordbook of this purpose that already holds any of the words. Null when none holds
 * them or when they are spread over several wordbooks.
 */
export async function findWordbookHoldingWords(
  purposeId: string,
  wordIds: readonly string[],
  handle: DbHandle = db,
  themeId?: string,
) {
  if (!themeId || wordIds.length === 0) return null
  const memberships = await handle
    .select({
      wordbookId: wordbooks.id,
      name: wordbooks.name,
      themeId: wordbooks.themeId,
      wordId: wordbookWords.wordId,
    })
    .from(wordbookWords)
    .innerJoin(wordbooks, eq(wordbooks.id, wordbookWords.wordbookId))
    .where(
      and(
        eq(wordbooks.purposeId, purposeId),
        eq(wordbooks.themeId, themeId),
        isNull(wordbooks.archivedAt),
        isNull(wordbookWords.archivedAt),
        inArray(wordbookWords.wordId, [...wordIds]),
      ),
    )
  const [first] = memberships
  if (!first || memberships.some((row) => row.wordbookId !== first.wordbookId)) return null
  return {
    wordbookId: first.wordbookId,
    themeId: first.themeId,
    name: first.name,
    memberWordIds: memberships.map((row) => row.wordId),
  }
}

/** Folds width, case and surrounding quotes so a spoken wordbook name matches its stored name. */
function wordbookNameKey(name: string) {
  return name
    .normalize('NFKC')
    .trim()
    .replace(/^[《「『“"']+|[》」』”"']+$/gu, '')
    .trim()
    .toLocaleLowerCase('zh-CN')
}

export type NamedWordbookResolution =
  | { status: 'resolved'; wordbook: { id: string; name: string } }
  | { status: 'not_found' }
  | { status: 'ambiguous'; count: number }
  | { status: 'other_purpose'; purposeName: string }

/**
 * Resolves the wordbook an operator named for one purpose (ADR 0078): exactly one active
 * wordbook of that purpose must carry the name. A name found only under another purpose is
 * reported, never adopted.
 */
export async function resolveNamedWordbook(
  purposeName: string,
  wordbookName: string,
  handle: DbHandle = db,
): Promise<NamedWordbookResolution> {
  const key = wordbookNameKey(wordbookName)
  if (!key) return { status: 'not_found' }
  const purpose = await findLearningPurpose(purposeName, handle)
  const rows = await handle
    .select({
      id: wordbooks.id,
      name: wordbooks.name,
      purposeId: wordbooks.purposeId,
      purposeName: learningPurposes.name,
    })
    .from(wordbooks)
    .innerJoin(learningPurposes, eq(learningPurposes.id, wordbooks.purposeId))
    .innerJoin(contentThemes, eq(contentThemes.id, wordbooks.themeId))
    .where(
      and(
        isNull(wordbooks.archivedAt),
        isNull(learningPurposes.archivedAt),
        isNull(contentThemes.archivedAt),
      ),
    )
  const named = rows.filter((row) => wordbookNameKey(row.name) === key)
  const inPurpose = named.filter((row) => row.purposeId === purpose?.id)
  const [only] = inPurpose
  if (only && inPurpose.length === 1) {
    return { status: 'resolved', wordbook: { id: only.id, name: only.name } }
  }
  if (inPurpose.length > 1) return { status: 'ambiguous', count: inPurpose.length }
  const [elsewhere] = named
  return elsewhere
    ? { status: 'other_purpose', purposeName: elsewhere.purposeName }
    : { status: 'not_found' }
}

/** One wordbook with the fields needed to check that a purpose may join it. */
export async function findWordbookForJoining(wordbookId: string, handle: DbHandle = db) {
  const [wordbook] = await handle
    .select({
      id: wordbooks.id,
      name: wordbooks.name,
      titleEn: wordbooks.titleEn,
      purposeId: wordbooks.purposeId,
      themeId: wordbooks.themeId,
      archivedAt: wordbooks.archivedAt,
      themeArchivedAt: contentThemes.archivedAt,
    })
    .from(wordbooks)
    .innerJoin(contentThemes, eq(contentThemes.id, wordbooks.themeId))
    .where(eq(wordbooks.id, wordbookId))
    .limit(1)
  return wordbook ?? null
}

/** The given words that are already active members of the wordbook. */
export async function findActiveMemberWordIds(
  wordbookId: string,
  wordIds: readonly string[],
  handle: DbHandle = db,
) {
  if (wordIds.length === 0) return []
  const rows = await handle
    .select({ wordId: wordbookWords.wordId })
    .from(wordbookWords)
    .where(
      and(
        eq(wordbookWords.wordbookId, wordbookId),
        isNull(wordbookWords.archivedAt),
        inArray(wordbookWords.wordId, [...wordIds]),
      ),
    )
  return rows.map((row) => row.wordId)
}

export async function listLearningPurposes(
  handle: DbHandle = db,
  input: { includeArchived?: boolean } = {},
) {
  return handle
    .select({ id: learningPurposes.id, code: learningPurposes.code, name: learningPurposes.name })
    .from(learningPurposes)
    .where(input.includeArchived ? undefined : isNull(learningPurposes.archivedAt))
    .orderBy(asc(learningPurposes.name))
}
