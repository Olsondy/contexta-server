import { and, asc, eq, gte, inArray, isNull, lt, type SQL, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  adminUsers,
  contentThemes,
  learningPurposes,
  wordbooks,
  wordbookWords,
  wordLearningPriorities,
  wordLearningPriorityAssessments,
  words,
} from '@/db/schema'
import { businessDateRange } from '@/lib/business-calendar'
import { appendAuditLog, type DbTransaction } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import {
  type AdoptSuggestionsInput,
  adoptSuggestionsInputSchema,
  type LearningPriorityBasis,
  type LearningPriorityLevel,
  type LearningPriorityReference,
  type PriorityFilter,
  type PriorityRange,
  type SetWordPriorityInput,
  type SetWordsPriorityInput,
  setWordPriorityInputSchema,
  setWordsPriorityInputSchema,
  suggestionReason,
} from '@/modules/content/learning-priority/domain'
import {
  wordlistSuggestion,
  wordlistSuggestionLevelsJson,
} from '@/modules/content/learning-priority/wordlist-reference'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import { wordSearchCondition } from '@/modules/content/word-search'

function assertPermission(actor: ContentActor, permission: 'read' | 'update', label: string) {
  if (!hasAdminPermission(actor.role, { content: [permission] })) {
    throw new ContentServiceError(`当前角色无权${label}`, 'INSUFFICIENT_PERMISSION')
  }
}

function validationFailed(error: z.ZodError): ContentServiceError {
  const fieldErrors = z.flattenError(error).fieldErrors as Record<string, string[]>
  return new ContentServiceError('请检查表单输入', 'VALIDATION_FAILED', fieldErrors)
}

// ---------------------------------------------------------------------------
// Scope options and list conditions
// ---------------------------------------------------------------------------

export type PriorityThemeOption = {
  themeId: string
  themeName: string
  wordbookNames: string[]
}
export type PriorityPurposeOption = {
  purposeId: string
  purposeName: string
  themes: PriorityThemeOption[]
}

/** Purposes and themes that currently have at least one active wordbook. */
export async function listPriorityScopeOptions(
  actor: ContentActor,
): Promise<PriorityPurposeOption[]> {
  assertPermission(actor, 'read', '查看学习优先级')
  const rows = await db
    .select({
      purposeId: learningPurposes.id,
      purposeName: learningPurposes.name,
      themeId: contentThemes.id,
      themeName: contentThemes.name,
      wordbookName: wordbooks.name,
    })
    .from(wordbooks)
    .innerJoin(learningPurposes, eq(learningPurposes.id, wordbooks.purposeId))
    .innerJoin(contentThemes, eq(contentThemes.id, wordbooks.themeId))
    .where(isNull(wordbooks.archivedAt))
    .orderBy(asc(learningPurposes.name), asc(contentThemes.name), asc(wordbooks.name))

  const purposes = new Map<string, PriorityPurposeOption>()
  for (const row of rows) {
    const purpose = purposes.get(row.purposeId) ?? {
      purposeId: row.purposeId,
      purposeName: row.purposeName,
      themes: [],
    }
    purposes.set(row.purposeId, purpose)
    const theme = purpose.themes.find((item) => item.themeId === row.themeId)
    if (theme) theme.wordbookNames.push(row.wordbookName)
    else
      purpose.themes.push({
        themeId: row.themeId,
        themeName: row.themeName,
        wordbookNames: [row.wordbookName],
      })
  }
  return [...purposes.values()]
}

function rangeSql(range: PriorityRange): SQL {
  return sql`${range.purposeId ? sql` and wb.purpose_id = ${range.purposeId}` : sql``}${
    range.purposeId && range.themeId ? sql` and wb.theme_id = ${range.themeId}` : sql``
  }`
}

function memberInRange(range: PriorityRange): SQL {
  return sql`exists (
    select 1 from wordbook_words ww join wordbooks wb on wb.id = ww.wordbook_id
    where ww.word_id = ${words.id} and ww.archived_at is null and wb.archived_at is null${rangeSql(range)}
  )`
}

function unsetInRange(range: PriorityRange): SQL {
  return sql`exists (
    select 1 from wordbook_words ww join wordbooks wb on wb.id = ww.wordbook_id
    where ww.word_id = ${words.id} and ww.archived_at is null and wb.archived_at is null${rangeSql(range)}
      and not exists (
        select 1 from word_learning_priorities p
        where p.word_id = ww.word_id and p.purpose_id = wb.purpose_id and p.theme_id = wb.theme_id
      )
  )`
}

/** The suggested level of the outer `words` row, or null when neither list has the Word. */
function suggestedLevel(): SQL {
  return sql`(${wordlistSuggestionLevelsJson()}::jsonb ->> ${words.normalizedLemma})`
}

/** A member scope in the range whose value is set and differs from the suggestion. */
function differsInRange(range: PriorityRange): SQL {
  return sql`exists (
    select 1 from wordbook_words ww join wordbooks wb on wb.id = ww.wordbook_id
      join word_learning_priorities p
        on p.word_id = ww.word_id and p.purpose_id = wb.purpose_id and p.theme_id = wb.theme_id
    where ww.word_id = ${words.id} and ww.archived_at is null and wb.archived_at is null${rangeSql(range)}
      and p.level <> ${suggestedLevel()}
  )`
}

/**
 * Word-list condition for the Word registry. With a purpose the list is limited to members of
 * that range; the priority filter is interpreted for one exact scope or across the range.
 */
export function priorityWordCondition(
  range: PriorityRange,
  filter: PriorityFilter,
): SQL | undefined {
  const conditions: SQL[] = []
  if (range.purposeId) conditions.push(memberInRange(range))
  if (filter === 'high' || filter === 'medium' || filter === 'low') {
    if (!range.purposeId || !range.themeId) return and(...conditions)
    conditions.push(sql`exists (
      select 1 from word_learning_priorities p
      where p.word_id = ${words.id} and p.purpose_id = ${range.purposeId}
        and p.theme_id = ${range.themeId} and p.level = ${filter}
    )`)
  } else if (filter === 'unset' || filter === 'has-unset') {
    conditions.push(unsetInRange(range))
  } else if (filter === 'differs' || filter === 'has-differs') {
    if (filter === 'differs' && (!range.purposeId || !range.themeId)) return and(...conditions)
    conditions.push(differsInRange(range))
  } else if (filter === 'complete') {
    conditions.push(memberInRange(range), sql`not ${unsetInRange(range)}`)
  }
  return conditions.length ? and(...conditions) : undefined
}

// ---------------------------------------------------------------------------
// Reading values
// ---------------------------------------------------------------------------

export type WordPriorityScope = {
  purposeId: string
  purposeName: string
  themeId: string
  themeName: string
  wordbookNames: string[]
  level: LearningPriorityLevel | null
  reasonZh: string | null
  updatedByName: string | null
  updatedAt: Date | null
}

async function loadScopes(
  wordIds: string[],
  range: PriorityRange,
  handle: typeof db | DbTransaction = db,
): Promise<Map<string, WordPriorityScope[]>> {
  const result = new Map<string, WordPriorityScope[]>()
  if (wordIds.length === 0) return result
  const rows = await handle
    .select({
      wordId: wordbookWords.wordId,
      purposeId: wordbooks.purposeId,
      purposeName: learningPurposes.name,
      themeId: wordbooks.themeId,
      themeName: contentThemes.name,
      wordbookNames: sql<
        string[]
      >`array_agg(distinct ${wordbooks.name} order by ${wordbooks.name})`.as('wordbook_names'),
      level: wordLearningPriorities.level,
      reasonZh: wordLearningPriorities.reasonZh,
      updatedAt: wordLearningPriorities.updatedAt,
      updatedByName: adminUsers.name,
    })
    .from(wordbookWords)
    .innerJoin(wordbooks, eq(wordbooks.id, wordbookWords.wordbookId))
    .innerJoin(learningPurposes, eq(learningPurposes.id, wordbooks.purposeId))
    .innerJoin(contentThemes, eq(contentThemes.id, wordbooks.themeId))
    .leftJoin(
      wordLearningPriorities,
      and(
        eq(wordLearningPriorities.wordId, wordbookWords.wordId),
        eq(wordLearningPriorities.purposeId, wordbooks.purposeId),
        eq(wordLearningPriorities.themeId, wordbooks.themeId),
      ),
    )
    .leftJoin(adminUsers, eq(adminUsers.id, wordLearningPriorities.updatedByAdminUserId))
    .where(
      and(
        inArray(wordbookWords.wordId, wordIds),
        isNull(wordbookWords.archivedAt),
        isNull(wordbooks.archivedAt),
        range.purposeId ? eq(wordbooks.purposeId, range.purposeId) : undefined,
        range.purposeId && range.themeId ? eq(wordbooks.themeId, range.themeId) : undefined,
      ),
    )
    .groupBy(
      wordbookWords.wordId,
      wordbooks.purposeId,
      learningPurposes.name,
      wordbooks.themeId,
      contentThemes.name,
      wordLearningPriorities.level,
      wordLearningPriorities.reasonZh,
      wordLearningPriorities.updatedAt,
      adminUsers.name,
    )
    .orderBy(asc(learningPurposes.name), asc(contentThemes.name))
  for (const { wordId, ...scope } of rows) {
    result.set(wordId, [...(result.get(wordId) ?? []), scope])
  }
  return result
}

/** Scope values of the listed Words inside the current purpose/theme range. */
export async function loadWordPriorityScopes(
  wordIds: string[],
  range: PriorityRange,
  actor: ContentActor,
): Promise<Map<string, WordPriorityScope[]>> {
  assertPermission(actor, 'read', '查看学习优先级')
  return loadScopes(wordIds, range)
}

export type WordPriorityDetail = {
  word: { id: string; lemma: string; archived: boolean }
  scopes: WordPriorityScope[]
}

/** Every scope a Word belongs to, for the cross-scope Sheet. */
export async function getWordPriorityDetail(
  wordId: string,
  actor: ContentActor,
): Promise<WordPriorityDetail | null> {
  assertPermission(actor, 'read', '查看学习优先级')
  if (!z.uuid().safeParse(wordId).success) return null
  const [word] = await db
    .select({ id: words.id, lemma: words.lemma, archivedAt: words.archivedAt })
    .from(words)
    .where(eq(words.id, wordId))
  if (!word) return null
  const scopes = (await loadScopes([word.id], { purposeId: null, themeId: null })).get(word.id)
  return {
    word: { id: word.id, lemma: word.lemma, archived: Boolean(word.archivedAt) },
    scopes: scopes ?? [],
  }
}

// ---------------------------------------------------------------------------
// Writing values
// ---------------------------------------------------------------------------

type ScopeKey = { purposeId: string; themeId: string }

async function membersInScope(tx: DbTransaction, wordIds: string[], scope: ScopeKey) {
  const rows = await tx
    .selectDistinct({ wordId: wordbookWords.wordId })
    .from(wordbookWords)
    .innerJoin(wordbooks, eq(wordbooks.id, wordbookWords.wordbookId))
    .where(
      and(
        inArray(wordbookWords.wordId, wordIds),
        isNull(wordbookWords.archivedAt),
        isNull(wordbooks.archivedAt),
        eq(wordbooks.purposeId, scope.purposeId),
        eq(wordbooks.themeId, scope.themeId),
      ),
    )
  return new Set(rows.map((row) => row.wordId))
}

type Decision = {
  level: LearningPriorityLevel | null
  reasonZh: string
  basis: LearningPriorityBasis
  reference: LearningPriorityReference | null
}

const editorial = (level: LearningPriorityLevel | null, reasonZh: string): Decision => ({
  level,
  reasonZh,
  basis: 'editorial',
  reference: null,
})

/** Appends one decision and moves the current projection; unchanged values are skipped. */
async function writeDecision(
  tx: DbTransaction,
  actor: ContentActor,
  wordId: string,
  scope: ScopeKey,
  decision: Decision,
  now: Date,
): Promise<{ changed: boolean; previousLevel: LearningPriorityLevel | null }> {
  const { level, reasonZh } = decision
  const [current] = await tx
    .select({ level: wordLearningPriorities.level, reasonZh: wordLearningPriorities.reasonZh })
    .from(wordLearningPriorities)
    .where(
      and(
        eq(wordLearningPriorities.wordId, wordId),
        eq(wordLearningPriorities.purposeId, scope.purposeId),
        eq(wordLearningPriorities.themeId, scope.themeId),
      ),
    )
    .for('update')
  const previousLevel = current?.level ?? null
  if (previousLevel === level && (level === null || current?.reasonZh === reasonZh)) {
    return { changed: false, previousLevel }
  }
  const [assessment] = await tx
    .insert(wordLearningPriorityAssessments)
    .values({
      wordId,
      purposeId: scope.purposeId,
      themeId: scope.themeId,
      level,
      reasonZh: level ? reasonZh : null,
      basis: level ? decision.basis : null,
      reference: level ? decision.reference : null,
      actorAdminUserId: actor.adminUserId,
      requestId: actor.requestId,
      createdAt: now,
    })
    .returning({ id: wordLearningPriorityAssessments.id })
  if (!assessment) throw new Error('Failed to append learning priority assessment')
  if (level === null) {
    await tx
      .delete(wordLearningPriorities)
      .where(
        and(
          eq(wordLearningPriorities.wordId, wordId),
          eq(wordLearningPriorities.purposeId, scope.purposeId),
          eq(wordLearningPriorities.themeId, scope.themeId),
        ),
      )
  } else {
    const values = {
      level,
      reasonZh,
      basis: decision.basis,
      assessmentId: assessment.id,
      updatedByAdminUserId: actor.adminUserId,
      updatedAt: now,
    }
    await tx
      .insert(wordLearningPriorities)
      .values({ wordId, purposeId: scope.purposeId, themeId: scope.themeId, ...values })
      .onConflictDoUpdate({
        target: [
          wordLearningPriorities.wordId,
          wordLearningPriorities.purposeId,
          wordLearningPriorities.themeId,
        ],
        set: values,
      })
  }
  return { changed: true, previousLevel }
}

export async function setWordLearningPriority(
  rawInput: SetWordPriorityInput | unknown,
  actor: ContentActor,
): Promise<{ changed: boolean }> {
  assertPermission(actor, 'update', '设置学习优先级')
  const parsed = setWordPriorityInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailed(parsed.error)
  const { wordId, purposeId, themeId, level, reasonZh } = parsed.data
  const scope = { purposeId, themeId }

  return db.transaction(async (tx) => {
    const [word] = await tx
      .select({ id: words.id, archivedAt: words.archivedAt })
      .from(words)
      .where(eq(words.id, wordId))
      .for('update')
    if (!word) throw new ContentServiceError('词条不存在', 'NOT_FOUND')
    if (word.archivedAt) {
      throw new ContentServiceError('词条已归档，恢复后才能设置学习优先级', 'INVALID_STATE')
    }
    if (!(await membersInScope(tx, [wordId], scope)).has(wordId)) {
      throw new ContentServiceError('词条不在该用途和主题的词本中', 'INVALID_STATE')
    }
    const result = await writeDecision(
      tx,
      actor,
      wordId,
      scope,
      editorial(level, reasonZh),
      new Date(),
    )
    if (result.changed) {
      await appendAuditLog(
        actor,
        {
          action: level ? 'word.learning_priority_set' : 'word.learning_priority_cleared',
          targetType: 'word',
          targetId: wordId,
          metadata: { purposeId, themeId, level, previousLevel: result.previousLevel },
        },
        tx,
      )
    }
    return { changed: result.changed }
  })
}

export type BulkPriorityResult = {
  changedCount: number
  unchangedCount: number
  skippedArchivedCount: number
  skippedOutsideScopeCount: number
}

/** One level for up to 100 Words in one exact scope; archived and non-member Words are skipped. */
export async function setWordsLearningPriority(
  rawInput: SetWordsPriorityInput | unknown,
  actor: ContentActor,
): Promise<BulkPriorityResult> {
  assertPermission(actor, 'update', '批量设置学习优先级')
  const parsed = setWordsPriorityInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailed(parsed.error)
  const { wordIds, purposeId, themeId, level, reasonZh } = parsed.data
  const scope = { purposeId, themeId }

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
    const active = selected.filter((word) => !word.archivedAt).map((word) => word.id)
    const members = await membersInScope(tx, active, scope)
    const targets = active.filter((id) => members.has(id))
    const now = new Date()
    const changed: string[] = []
    for (const wordId of targets) {
      const result = await writeDecision(tx, actor, wordId, scope, editorial(level, reasonZh), now)
      if (result.changed) changed.push(wordId)
    }
    if (changed.length) {
      await appendAuditLog(
        actor,
        {
          action: 'words.learning_priority_bulk_set',
          targetType: 'word',
          metadata: { purposeId, themeId, level, wordIds: changed, count: changed.length },
        },
        tx,
      )
    }
    return {
      changedCount: changed.length,
      unchangedCount: targets.length - changed.length,
      skippedArchivedCount: selected.length - active.length,
      skippedOutsideScopeCount: active.length - targets.length,
    }
  })
}

// ---------------------------------------------------------------------------
// Adopting word-list suggestions (ADR 0096 §3–4)
// ---------------------------------------------------------------------------

type ScopePair = ScopeKey & {
  wordId: string
  lemma: string
  level: LearningPriorityLevel | null
}

/** Active wordbook memberships of the matched Words inside the range, with their current value. */
async function memberPairs(
  handle: typeof db | DbTransaction,
  wordCondition: SQL | undefined,
  range: PriorityRange,
): Promise<ScopePair[]> {
  return handle
    .selectDistinct({
      wordId: words.id,
      lemma: words.lemma,
      purposeId: wordbooks.purposeId,
      themeId: wordbooks.themeId,
      level: wordLearningPriorities.level,
    })
    .from(wordbookWords)
    .innerJoin(words, eq(words.id, wordbookWords.wordId))
    .innerJoin(wordbooks, eq(wordbooks.id, wordbookWords.wordbookId))
    .leftJoin(
      wordLearningPriorities,
      and(
        eq(wordLearningPriorities.wordId, wordbookWords.wordId),
        eq(wordLearningPriorities.purposeId, wordbooks.purposeId),
        eq(wordLearningPriorities.themeId, wordbooks.themeId),
      ),
    )
    .where(
      and(
        wordCondition,
        isNull(wordbookWords.archivedAt),
        isNull(wordbooks.archivedAt),
        range.purposeId ? eq(wordbooks.purposeId, range.purposeId) : undefined,
        range.purposeId && range.themeId ? eq(wordbooks.themeId, range.themeId) : undefined,
      ),
    )
    .orderBy(asc(words.id), asc(wordbooks.purposeId), asc(wordbooks.themeId))
}

const emptyLevelCounts = (): Record<LearningPriorityLevel, number> => ({
  high: 0,
  medium: 0,
  low: 0,
})

/** Splits pairs into those a suggestion would change and the reasons the others are skipped. */
function planAdoption(pairs: ScopePair[], onlyUnset: boolean) {
  const targets: Array<
    ScopePair & { suggestion: NonNullable<ReturnType<typeof wordlistSuggestion>> }
  > = []
  let noSuggestion = 0
  let unchanged = 0
  for (const pair of pairs) {
    if (onlyUnset && pair.level) continue
    const suggestion = wordlistSuggestion(pair.lemma)
    if (!suggestion) noSuggestion += 1
    else if (suggestion.level === pair.level) unchanged += 1
    else targets.push({ ...pair, suggestion })
  }
  const byLevel = emptyLevelCounts()
  for (const target of targets) byLevel[target.suggestion.level] += 1
  return { targets, noSuggestion, unchanged, byLevel }
}

export type SuggestionRangeFilter = {
  query: string
  archived: 'active' | 'archived' | 'all'
  range: PriorityRange
  priority: PriorityFilter
  /** Registration date range, `YYYY-MM-DD` business days. */
  createdFrom?: string | null
  createdTo?: string | null
}

/** The registry's current filter result over all pages, limited to Words that can be set. */
function rangeWordCondition(filter: SuggestionRangeFilter): SQL | undefined {
  if (filter.archived === 'archived') return sql`false`
  const { createdFrom, createdBefore } = businessDateRange(filter.createdFrom, filter.createdTo)
  return and(
    isNull(words.archivedAt),
    wordSearchCondition(filter.query),
    priorityWordCondition(filter.range, filter.priority),
    createdFrom ? gte(words.createdAt, createdFrom) : undefined,
    createdBefore ? lt(words.createdAt, createdBefore) : undefined,
  )
}

const normalizedRange = (purposeId: string | null, themeId: string | null): PriorityRange => ({
  purposeId,
  themeId: purposeId ? themeId : null,
})

export type SuggestionFillPreview = {
  /** Unset Word × scope pairs a suggestion would fill. */
  pairCount: number
  wordCount: number
  byLevel: Record<LearningPriorityLevel, number>
  /** Unset pairs whose Word is in neither list; they stay unset. */
  noSuggestionCount: number
}

/** What “按建议填写未设置” would do for the registry's current filter result. */
export async function previewSuggestionFill(
  filter: SuggestionRangeFilter,
  actor: ContentActor,
): Promise<SuggestionFillPreview> {
  assertPermission(actor, 'read', '查看学习优先级')
  const range = normalizedRange(filter.range.purposeId, filter.range.themeId)
  const pairs = await memberPairs(db, rangeWordCondition({ ...filter, range }), range)
  const plan = planAdoption(pairs, true)
  return {
    pairCount: plan.targets.length,
    wordCount: new Set(plan.targets.map((target) => target.wordId)).size,
    byLevel: plan.byLevel,
    noSuggestionCount: plan.noSuggestion,
  }
}

export type AdoptSuggestionsResult = {
  changedCount: number
  wordCount: number
  byLevel: Record<LearningPriorityLevel, number>
  skippedNoSuggestionCount: number
  skippedUnchangedCount: number
  skippedArchivedCount: number
  skippedOutsideScopeCount: number
}

const AUDIT_WORD_ID_LIMIT = 100

async function writeSuggestionPlan(
  tx: DbTransaction,
  actor: ContentActor,
  plan: ReturnType<typeof planAdoption>,
  auditMetadata: Record<string, unknown>,
) {
  const now = new Date()
  const changedWords = new Set<string>()
  let changedCount = 0
  for (const target of plan.targets) {
    const result = await writeDecision(
      tx,
      actor,
      target.wordId,
      target,
      {
        level: target.suggestion.level,
        reasonZh: suggestionReason(target.suggestion),
        basis: 'wordlist_reference',
        reference: target.suggestion.reference,
      },
      now,
    )
    if (result.changed) {
      changedCount += 1
      changedWords.add(target.wordId)
    }
  }
  if (changedCount) {
    const wordIds = [...changedWords]
    await appendAuditLog(
      actor,
      {
        action: 'words.learning_priority_suggestions_adopted',
        targetType: 'word',
        targetId: wordIds.length === 1 ? wordIds[0] : undefined,
        metadata: {
          ...auditMetadata,
          changedCount,
          byLevel: plan.byLevel,
          wordCount: wordIds.length,
          wordIds: wordIds.slice(0, AUDIT_WORD_ID_LIMIT),
          wordIdsTruncated: wordIds.length > AUDIT_WORD_ID_LIMIT,
        },
      },
      tx,
    )
  }
  return { changedCount, wordCount: changedWords.size, byLevel: plan.byLevel }
}

/** Fills only unset priorities after scheme membership exists, in the approval transaction. */
export async function fillSchemeLearningPrioritiesWithTransaction(
  input: ScopeKey & { wordIds: string[]; batchId: string },
  actor: ContentActor,
  tx: DbTransaction,
): Promise<AdoptSuggestionsResult> {
  assertPermission(actor, 'update', '采用学习优先级建议')
  const wordIds = [...new Set(input.wordIds)]
  const selected = wordIds.length
    ? await tx
        .select({ id: words.id, archivedAt: words.archivedAt })
        .from(words)
        .where(inArray(words.id, wordIds))
        .orderBy(asc(words.id))
        .for('update')
    : []
  if (selected.length !== wordIds.length) {
    throw new ContentServiceError('部分词条不存在，请刷新后重新选择', 'NOT_FOUND')
  }
  const active = selected.filter((word) => !word.archivedAt).map((word) => word.id)
  const pairs = active.length ? await memberPairs(tx, inArray(words.id, active), input) : []
  const plan = planAdoption(pairs, true)
  return {
    ...(await writeSuggestionPlan(tx, actor, plan, {
      mode: 'scheme-unset',
      source: 'scheme_approval',
      batchId: input.batchId,
      purposeId: input.purposeId,
      themeId: input.themeId,
    })),
    skippedNoSuggestionCount: plan.noSuggestion,
    skippedUnchangedCount: plan.unchanged,
    skippedArchivedCount: selected.length - active.length,
    skippedOutsideScopeCount: active.length - new Set(pairs.map((pair) => pair.wordId)).size,
  }
}

/**
 * Writes suggestions as `wordlist_reference` decisions with the rule version, list and rank. The
 * chosen-Words mode replaces differing values; the Word and range modes only fill unset scopes.
 */
export async function adoptLearningPrioritySuggestions(
  rawInput: AdoptSuggestionsInput | unknown,
  actor: ContentActor,
): Promise<AdoptSuggestionsResult> {
  assertPermission(actor, 'update', '采用学习优先级建议')
  const parsed = adoptSuggestionsInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailed(parsed.error)
  const input = parsed.data

  return db.transaction(async (tx) => {
    let pairs: ScopePair[]
    let onlyUnset = true
    let skippedArchivedCount = 0
    let skippedOutsideScopeCount = 0
    if (input.mode === 'scope-words') {
      onlyUnset = false
      const selected = await tx
        .select({ id: words.id, archivedAt: words.archivedAt })
        .from(words)
        .where(inArray(words.id, input.wordIds))
        .orderBy(asc(words.id))
        .for('update')
      if (selected.length !== input.wordIds.length) {
        throw new ContentServiceError('部分词条不存在，请刷新后重新选择', 'NOT_FOUND')
      }
      const active = selected.filter((word) => !word.archivedAt).map((word) => word.id)
      skippedArchivedCount = selected.length - active.length
      pairs = active.length
        ? await memberPairs(tx, inArray(words.id, active), {
            purposeId: input.purposeId,
            themeId: input.themeId,
          })
        : []
      skippedOutsideScopeCount = active.length - new Set(pairs.map((pair) => pair.wordId)).size
    } else if (input.mode === 'word-unset') {
      const [word] = await tx
        .select({ id: words.id, archivedAt: words.archivedAt })
        .from(words)
        .where(eq(words.id, input.wordId))
        .for('update')
      if (!word) throw new ContentServiceError('词条不存在', 'NOT_FOUND')
      if (word.archivedAt) {
        throw new ContentServiceError('词条已归档，恢复后才能设置学习优先级', 'INVALID_STATE')
      }
      pairs = await memberPairs(tx, eq(words.id, word.id), { purposeId: null, themeId: null })
    } else {
      const range = normalizedRange(input.purposeId, input.themeId)
      const locked = await tx
        .select({ id: words.id })
        .from(words)
        .where(rangeWordCondition({ ...input, range }))
        .orderBy(asc(words.id))
        .for('update')
      pairs = locked.length
        ? await memberPairs(
            tx,
            inArray(
              words.id,
              locked.map((word) => word.id),
            ),
            range,
          )
        : []
    }

    const plan = planAdoption(pairs, onlyUnset)
    return {
      ...(await writeSuggestionPlan(tx, actor, plan, {
        mode: input.mode,
        ...(input.mode === 'scope-words'
          ? { purposeId: input.purposeId, themeId: input.themeId }
          : input.mode === 'range-unset'
            ? {
                purposeId: input.purposeId,
                themeId: input.themeId,
                priority: input.priority,
                createdFrom: input.createdFrom,
                createdTo: input.createdTo,
              }
            : {}),
      })),
      skippedNoSuggestionCount: plan.noSuggestion,
      skippedUnchangedCount: plan.unchanged,
      skippedArchivedCount,
      skippedOutsideScopeCount,
    }
  })
}

/** Current value for Release freezing: one Word in the wordbook's purpose and theme. */
export async function currentLearningPriority(
  handle: typeof db | DbTransaction,
  scope: ScopeKey & { wordId: string },
): Promise<{ level: LearningPriorityLevel; assessmentId: string } | null> {
  const [row] = await handle
    .select({
      level: wordLearningPriorities.level,
      assessmentId: wordLearningPriorities.assessmentId,
    })
    .from(wordLearningPriorities)
    .where(
      and(
        eq(wordLearningPriorities.wordId, scope.wordId),
        eq(wordLearningPriorities.purposeId, scope.purposeId),
        eq(wordLearningPriorities.themeId, scope.themeId),
      ),
    )
  return row ?? null
}
