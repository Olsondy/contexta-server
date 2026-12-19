import { count, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import { wordRevisions, words } from '@/db/schema'
import { hasAdminPermission } from '@/modules/auth/roles'
import { type ContentActor, ContentServiceError } from '@/modules/content/service'
import { getGenerationTaskCenter } from './task-center-service'
import { getWordbookDetail, listWordbooks } from './wordbook-service'

const queryInputSchema = z.strictObject({
  query: z.string().trim().min(1).max(500).optional(),
  targetId: z.uuid().optional(),
})

export async function getWordbookSummaryTool(input: unknown, actor: ContentActor) {
  const parsed = queryInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ContentServiceError('词本查询参数不正确', 'VALIDATION_FAILED')
  }
  if (parsed.data.targetId) {
    const detail = await getWordbookDetail(parsed.data.targetId, {}, actor)
    if (!detail) return { status: 'not_found' as const }
    return {
      status: 'found' as const,
      wordbook: {
        id: detail.id,
        code: detail.code,
        name: detail.name,
        description: detail.description,
        category: detail.purposeName,
        theme: {
          id: detail.themeId,
          name: detail.themeName,
          scenes: detail.scenes,
        },
        archived: Boolean(detail.archivedAt),
        memberCount: detail.memberTotal,
        updatedAt: detail.updatedAt.toISOString(),
      },
    }
  }
  const result = await listWordbooks(
    {
      query: parsed.data.query,
      archived: 'all',
      pageSize: 10,
    },
    actor,
  )
  const normalizedQuery = parsed.data.query?.normalize('NFKC').trim().toLocaleLowerCase('zh-CN')
  const exact = result.items.filter(
    (item) =>
      item.id === parsed.data.targetId ||
      item.code.toLocaleLowerCase('zh-CN') === normalizedQuery ||
      item.name.normalize('NFKC').trim().toLocaleLowerCase('zh-CN') === normalizedQuery,
  )
  const candidates = exact.length ? exact : result.items
  if (candidates.length === 0) return { status: 'not_found' as const }
  if (candidates.length > 1) {
    return {
      status: 'ambiguous' as const,
      candidates: candidates.slice(0, 5).map((item) => ({
        id: item.id,
        code: item.code,
        name: item.name,
        memberCount: item.memberCount,
      })),
    }
  }
  const item = candidates[0]
  if (!item) return { status: 'not_found' as const }
  return {
    status: 'found' as const,
    wordbook: {
      id: item.id,
      code: item.code,
      name: item.name,
      description: item.description,
      category: item.purposeName,
      theme: {
        id: item.themeId,
        name: item.themeName,
        scenes: item.scenes,
      },
      archived: Boolean(item.archivedAt),
      memberCount: item.memberCount,
      contentStatus: item.statusCounts,
      updatedAt: item.updatedAt.toISOString(),
    },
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
