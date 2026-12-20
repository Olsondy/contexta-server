import { count, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import { wordRevisions, words } from '@/db/schema'
import { hasAdminPermission } from '@/modules/auth/roles'
import { type ContentActor, ContentServiceError } from '@/modules/content/service'
import { getGenerationTaskCenter } from './task-center-service'
import { listWordbooks } from './wordbook-service'

const queryInputSchema = z.strictObject({
  query: z.string().trim().min(1).max(500).optional(),
  targetId: z.uuid().optional(),
})

type WordbookCard = Awaited<ReturnType<typeof listWordbooks>>['items'][number]

function normalized(value: string): string {
  return value.normalize('NFKC').trim().toLocaleLowerCase('zh-CN')
}

/** The facts a wordbook query returns to the model and to the query result card. */
function wordbookFacts(item: WordbookCard) {
  return {
    id: item.id,
    code: item.code,
    name: item.name,
    description: item.description,
    category: item.purposeName,
    theme: { id: item.themeId, name: item.themeName, scenes: item.scenes },
    accessTier: item.accessTier,
    archived: Boolean(item.archivedAt),
    memberCount: item.memberCount,
    publishedVersion: item.publishedVersion,
    contentStatus: item.statusCounts,
    updatedAt: item.updatedAt.toISOString(),
  }
}

/** Every wordbook the actor may read, archived ones included; the list is small and unpaged. */
async function allWordbooks(actor: ContentActor, query?: string) {
  return (await listWordbooks({ query, archived: 'all', all: true }, actor)).items
}

export async function getWordbookSummaryTool(input: unknown, actor: ContentActor) {
  const parsed = queryInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ContentServiceError('词本查询参数不正确', 'VALIDATION_FAILED')
  }
  const { query, targetId } = parsed.data
  const items = await allWordbooks(actor, targetId ? undefined : query)
  if (targetId) {
    const item = items.find((candidate) => candidate.id === targetId)
    return item
      ? { status: 'found' as const, wordbook: wordbookFacts(item) }
      : { status: 'not_found' as const }
  }
  const normalizedQuery = query ? normalized(query) : undefined
  const exact = items.filter(
    (item) =>
      normalizedQuery !== undefined &&
      (normalized(item.code) === normalizedQuery || normalized(item.name) === normalizedQuery),
  )
  const candidates = exact.length ? exact : items
  const [item] = candidates
  if (!item) return { status: 'not_found' as const }
  if (candidates.length > 1) {
    return {
      status: 'ambiguous' as const,
      total: candidates.length,
      candidates: candidates.slice(0, 10).map((candidate) => ({
        id: candidate.id,
        code: candidate.code,
        name: candidate.name,
        memberCount: candidate.memberCount,
      })),
    }
  }
  return { status: 'found' as const, wordbook: wordbookFacts(item) }
}

const LISTED_WORDBOOK_LIMIT = 30

const listWordbooksInputSchema = z.strictObject({
  query: z.string().trim().min(1).max(100).optional(),
  purpose: z.string().trim().min(1).max(80).optional(),
  archived: z.enum(['active', 'archived', 'all']).optional(),
  access: z.enum(['free', 'paid']).optional(),
  published: z.boolean().optional(),
})

export async function listWordbooksTool(input: unknown, actor: ContentActor) {
  const parsed = listWordbooksInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ContentServiceError('词本列表参数不正确', 'VALIDATION_FAILED')
  }
  const filters = { archived: 'active' as const, ...parsed.data }
  const purpose = filters.purpose ? normalized(filters.purpose) : undefined
  const matches = (await allWordbooks(actor, filters.query)).filter(
    (item) =>
      (filters.archived === 'all' ||
        Boolean(item.archivedAt) === (filters.archived === 'archived')) &&
      (!filters.access || item.accessTier === filters.access) &&
      (filters.published === undefined || (item.publishedVersion !== null) === filters.published) &&
      (!purpose || normalized(item.purposeName).includes(purpose)),
  )
  const byPurpose = new Map<
    string,
    { purpose: string; wordbooks: number; published: number; members: number }
  >()
  for (const item of matches) {
    const entry = byPurpose.get(item.purposeName) ?? {
      purpose: item.purposeName,
      wordbooks: 0,
      published: 0,
      members: 0,
    }
    entry.wordbooks += 1
    entry.members += item.memberCount
    if (item.publishedVersion !== null) entry.published += 1
    byPurpose.set(item.purposeName, entry)
  }
  return {
    status: 'found' as const,
    filters,
    total: matches.length,
    published: matches.filter((item) => item.publishedVersion !== null).length,
    shown: Math.min(matches.length, LISTED_WORDBOOK_LIMIT),
    byPurpose: [...byPurpose.values()],
    wordbooks: matches.slice(0, LISTED_WORDBOOK_LIMIT).map(wordbookFacts),
  }
}

export async function getContentStatisticsTool(input: unknown, actor: ContentActor) {
  const parsed = queryInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ContentServiceError('内容统计参数不正确', 'VALIDATION_FAILED')
  }
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看内容统计', 'INSUFFICIENT_PERMISSION')
  }
  const [[wordCount], [draftCount], [reviewCount], [approvedCount]] = await Promise.all([
    db.select({ value: count() }).from(words).where(isNull(words.archivedAt)),
    db.select({ value: count() }).from(wordRevisions).where(eq(wordRevisions.status, 'draft')),
    db.select({ value: count() }).from(wordRevisions).where(eq(wordRevisions.status, 'in_review')),
    db.select({ value: count() }).from(wordRevisions).where(eq(wordRevisions.status, 'approved')),
  ])
  return {
    status: 'found' as const,
    scope: parsed.data.query ?? '当前环境全部未归档基础词条',
    statistics: {
      words: wordCount?.value ?? 0,
      draft: draftCount?.value ?? 0,
      inReview: reviewCount?.value ?? 0,
      approved: approvedCount?.value ?? 0,
    },
    definitions: {
      words: '未归档基础词条数',
      draft: '所有 Draft Revision 记录数',
      inReview: '所有待审核 Revision 记录数',
      approved: '所有已审核 Revision 记录数',
    },
  }
}

export async function getTaskSummaryTool(input: unknown, actor: ContentActor) {
  const parsed = queryInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ContentServiceError('任务查询参数不正确', 'VALIDATION_FAILED')
  }
  const center = await getGenerationTaskCenter(actor)
  const normalized = parsed.data.query?.normalize('NFKC').trim().toLocaleLowerCase('zh-CN')
  const matches = center.batches.filter(
    (batch) =>
      batch.id === parsed.data.targetId ||
      batch.id.toLocaleLowerCase('zh-CN') === normalized ||
      batch.schemeName
        .normalize('NFKC')
        .trim()
        .toLocaleLowerCase('zh-CN')
        .includes(normalized ?? ''),
  )
  const candidates = parsed.data.targetId || normalized ? matches : center.batches.slice(0, 1)
  if (candidates.length === 0) return { status: 'not_found' as const }
  if (candidates.length > 1) {
    return {
      status: 'ambiguous' as const,
      candidates: candidates.slice(0, 5).map((batch) => ({
        id: batch.id,
        name: batch.schemeName,
        status: batch.status,
      })),
    }
  }
  const batch = candidates[0]
  if (!batch) return { status: 'not_found' as const }
  return {
    status: 'found' as const,
    task: {
      id: batch.id,
      name: batch.schemeName,
      status: batch.status,
      model: batch.model,
      total: batch.counts.total,
      succeeded: batch.counts.succeeded,
      failed: batch.counts.failed,
      running: batch.counts.running,
      queued: batch.counts.queued,
      createdAt: batch.createdAt,
      updatedAt: batch.updatedAt,
    },
  }
}

const LISTED_TASK_LIMIT = 10

const listTasksInputSchema = z.strictObject({
  /** attention: failed, partially succeeded or cancelled batches. */
  status: z.enum(['attention', 'pending', 'running', 'succeeded']).optional(),
  query: z.string().trim().min(1).max(100).optional(),
})

export async function listTasksTool(input: unknown, actor: ContentActor) {
  const parsed = listTasksInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ContentServiceError('任务列表参数不正确', 'VALIDATION_FAILED')
  }
  const center = await getGenerationTaskCenter(actor, {
    page: 1,
    status: parsed.data.status ?? 'all',
    ...(parsed.data.query ? { search: parsed.data.query } : {}),
  })
  return {
    status: 'found' as const,
    filters: {
      status: parsed.data.status ?? 'all',
      ...(parsed.data.query ? { query: parsed.data.query } : {}),
    },
    total: center.total,
    shown: Math.min(center.batches.length, LISTED_TASK_LIMIT),
    tasks: center.batches.slice(0, LISTED_TASK_LIMIT).map((batch) => ({
      id: batch.id,
      name: batch.schemeName,
      status: batch.status,
      purposes: batch.purposeNames,
      total: batch.counts.total,
      succeeded: batch.counts.succeeded,
      failed: batch.counts.failed,
      running: batch.counts.running,
      queued: batch.counts.queued,
      createdAt: batch.createdAt,
      updatedAt: batch.updatedAt,
    })),
  }
}
