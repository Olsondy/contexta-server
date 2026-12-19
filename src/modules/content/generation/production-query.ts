import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  backgroundJobs,
  contentThemes,
  generationBatchPurposes,
  generationRuns,
  wordbooks,
  wordbookWords,
  wordRevisions,
  words,
} from '@/db/schema'
import { hasAdminPermission } from '@/modules/auth/roles'
import { MAX_PRODUCTION_BATCH_WORDS } from '@/modules/content/generation/production-limits'
import type { ContentActor } from '@/modules/content/service'
import { ContentServiceError } from '@/modules/content/service'
import { normalizeLemma } from '@/modules/content/word-rules'

export const productionRevisionFilters = ['all', 'none', 'draft', 'in_review', 'approved'] as const
export const productionRunFilters = [
  'all',
  'never',
  'pending',
  'running',
  'succeeded',
  'failed',
  'cancelled',
] as const

export const productionCandidateFilterSchema = z.strictObject({
  query: z.string().trim().max(120).default(''),
  wordbookId: z.uuid().optional(),
  revisionStatus: z.enum(productionRevisionFilters).default('all'),
  runStatus: z.enum(productionRunFilters).default('all'),
  purposeId: z.uuid().optional(),
  themeId: z.uuid().optional(),
})

export type ProductionCandidateFilter = z.infer<typeof productionCandidateFilterSchema>

export type ProductionCandidateDto = {
  wordId: string
  lemma: string
  wordbookIds: string[]
  latestRevision: {
    id: string
    number: number
    status: 'draft' | 'in_review' | 'approved'
    updatedAt: string
  } | null
  latestRun: {
    id: string
    status: 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled'
    jobStatus: 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled'
    createdAt: string
  } | null
  archivedAt: string | null
  updatedAt: string
}

function assertRead(actor: ContentActor) {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看方案词条候选', 'INSUFFICIENT_PERMISSION')
  }
}

function parseFilter(rawInput: unknown): ProductionCandidateFilter {
  const parsed = productionCandidateFilterSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw new ContentServiceError('方案词条筛选条件不正确', 'VALIDATION_FAILED')
  }
  return parsed.data
}

export async function listProductionCandidates(
  rawInput: unknown,
  actor: ContentActor,
): Promise<{ filter: ProductionCandidateFilter; items: ProductionCandidateDto[] }> {
  assertRead(actor)
  const filter = parseFilter(rawInput)
  const wordRows = await db
    .select({ word: words })
    .from(words)
    .orderBy(asc(words.normalizedLemma))
    .limit(2_000)
  const wordIds = wordRows.map(({ word }) => word.id)
  if (wordIds.length === 0) return { filter, items: [] }

  const [membershipRows, revisionRows, runRows] = await Promise.all([
    db
      .select({ wordId: wordbookWords.wordId, wordbookId: wordbookWords.wordbookId })
      .from(wordbookWords)
      .where(and(inArray(wordbookWords.wordId, wordIds), isNull(wordbookWords.archivedAt))),
    db
      .select({
        id: wordRevisions.id,
        wordId: wordRevisions.wordId,
        number: wordRevisions.revisionNumber,
        status: wordRevisions.status,
        updatedAt: wordRevisions.updatedAt,
      })
      .from(wordRevisions)
      .innerJoin(contentThemes, eq(contentThemes.id, wordRevisions.themeId))
      .where(
        and(
          inArray(wordRevisions.wordId, wordIds),
          filter.purposeId ? eq(wordRevisions.purposeId, filter.purposeId) : undefined,
          filter.themeId ? eq(wordRevisions.themeId, filter.themeId) : undefined,
        ),
      )
      .orderBy(desc(wordRevisions.revisionNumber)),
    db
      .select({
        id: generationRuns.id,
        wordId: generationRuns.wordId,
        status: generationRuns.status,
        jobStatus: backgroundJobs.status,
        createdAt: generationRuns.createdAt,
      })
      .from(generationRuns)
      .innerJoin(backgroundJobs, eq(backgroundJobs.generationRunId, generationRuns.id))
      .innerJoin(
        generationBatchPurposes,
        eq(generationBatchPurposes.id, generationRuns.batchPurposeId),
      )
      .innerJoin(contentThemes, eq(contentThemes.id, generationBatchPurposes.themeId))
      .where(
        and(
          inArray(generationRuns.wordId, wordIds),
          filter.purposeId ? eq(generationBatchPurposes.purposeId, filter.purposeId) : undefined,
          filter.themeId ? eq(contentThemes.id, filter.themeId) : undefined,
        ),
      )
      .orderBy(desc(generationRuns.createdAt)),
  ])

  const wordbookIdsByWord = new Map<string, string[]>()
  for (const membership of membershipRows) {
    const ids = wordbookIdsByWord.get(membership.wordId) ?? []
    ids.push(membership.wordbookId)
    wordbookIdsByWord.set(membership.wordId, ids)
  }
  const latestRevisionByWord = new Map<string, (typeof revisionRows)[number]>()
  for (const revision of revisionRows) {
    if (!latestRevisionByWord.has(revision.wordId)) {
      latestRevisionByWord.set(revision.wordId, revision)
    }
  }
  const latestRunByWord = new Map<string, (typeof runRows)[number]>()
  for (const run of runRows) {
    if (!latestRunByWord.has(run.wordId)) latestRunByWord.set(run.wordId, run)
  }
  const normalizedQuery = normalizeLemma(filter.query)
  const items = wordRows
    .map(({ word }): ProductionCandidateDto => {
      const revision = latestRevisionByWord.get(word.id)
      const run = latestRunByWord.get(word.id)
      return {
        wordId: word.id,
        lemma: word.lemma,
        wordbookIds: wordbookIdsByWord.get(word.id) ?? [],
        latestRevision: revision
          ? {
              id: revision.id,
              number: revision.number,
              status: revision.status,
              updatedAt: revision.updatedAt.toISOString(),
            }
          : null,
        latestRun: run
          ? {
              id: run.id,
              status: run.status,
              jobStatus: run.jobStatus,
              createdAt: run.createdAt.toISOString(),
            }
          : null,
        archivedAt: word.archivedAt?.toISOString() ?? null,
        updatedAt: word.updatedAt.toISOString(),
      }
    })
    .filter((item) => {
      if (normalizedQuery && !normalizeLemma(item.lemma).includes(normalizedQuery)) return false
      if (filter.wordbookId && !item.wordbookIds.includes(filter.wordbookId)) return false
      if (
        filter.revisionStatus !== 'all' &&
        (filter.revisionStatus === 'none'
          ? item.latestRevision !== null
          : item.latestRevision?.status !== filter.revisionStatus)
      ) {
        return false
      }
      if (
        filter.runStatus !== 'all' &&
        (filter.runStatus === 'never'
          ? item.latestRun !== null
          : item.latestRun?.status !== filter.runStatus)
      ) {
        return false
      }
      return true
    })

  return { filter, items }
}

export async function listProductionFilterOptions(actor: ContentActor) {
  assertRead(actor)
  const wordbookRows = await db
    .select({ id: wordbooks.id, name: wordbooks.name })
    .from(wordbooks)
    .where(isNull(wordbooks.archivedAt))
    .orderBy(asc(wordbooks.name))
  return { wordbooks: wordbookRows }
}

export async function resolveProductionSelection(
  rawInput: unknown,
  actor: ContentActor,
): Promise<{ filter: ProductionCandidateFilter; wordIds: string[] }> {
  const parsed = z
    .strictObject({
      filter: productionCandidateFilterSchema,
      scope: z.enum(['explicit', 'all_filtered']),
      wordIds: z.array(z.uuid()).max(MAX_PRODUCTION_BATCH_WORDS).default([]),
    })
    .safeParse(rawInput)
  if (!parsed.success) {
    throw new ContentServiceError('批量选择参数不正确', 'VALIDATION_FAILED')
  }
  const { filter, items } = await listProductionCandidates(parsed.data.filter, actor)
  const filteredIds = new Set(items.map((item) => item.wordId))
  const wordIds =
    parsed.data.scope === 'all_filtered'
      ? items.map((item) => item.wordId)
      : [...new Set(parsed.data.wordIds)]
  if (wordIds.length === 0) {
    throw new ContentServiceError('请至少选择一个词条', 'VALIDATION_FAILED')
  }
  if (wordIds.length > MAX_PRODUCTION_BATCH_WORDS) {
    throw new ContentServiceError(
      `单个批次最多选择 ${MAX_PRODUCTION_BATCH_WORDS} 个词条`,
      'VALIDATION_FAILED',
    )
  }
  if (wordIds.some((wordId) => !filteredIds.has(wordId))) {
    throw new ContentServiceError('部分选择已不符合当前筛选，请刷新后重选', 'CONFLICT')
  }
  return { filter, wordIds }
}
