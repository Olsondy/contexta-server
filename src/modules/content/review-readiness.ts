import { asc, desc, eq, inArray } from 'drizzle-orm'
import { db } from '@/db/client'
import { contentThemes, revisionContentModules, wordRevisions, words } from '@/db/schema'
import type { DbHandle } from '@/modules/audit/service'
import { projectContentPackageV2ToAdminDto } from '@/modules/content/generation/content-package-v2-adapter'
import { buildReleaseContentSnapshots } from '@/modules/content/release/snapshot-builder'
import {
  loadRevisionContentPackages,
  type RevisionContentPackage,
  revisionContentHash,
} from '@/modules/content/revision-content-service'

export const reviewReadinessReasonCodes = [
  'revision_not_found',
  'revision_not_latest',
  'word_archived',
  'content_owner_unavailable',
  'frozen_contract_missing',
  'content_missing',
  'content_schema_invalid',
  'content_hash_mismatch',
  'client_projection_invalid',
] as const

export type ReviewReadinessReasonCode = (typeof reviewReadinessReasonCodes)[number]

export type ReviewReadiness = {
  revisionId: string
  ready: boolean
  hasGeneratedContent: boolean
  contentHash: string | null
  reasons: ReviewReadinessReasonCode[]
}

export async function loadReviewReadiness(
  revisionIds: readonly string[],
  handle: DbHandle = db,
  options: { preloadedPackages?: ReadonlyMap<string, RevisionContentPackage | null> } = {},
): Promise<Map<string, ReviewReadiness>> {
  const uniqueIds = [...new Set(revisionIds)]
  const result = new Map<string, ReviewReadiness>()
  if (uniqueIds.length === 0) return result
  const rows = await handle
    .select({
      id: wordRevisions.id,
      wordId: wordRevisions.wordId,
      purposeId: wordRevisions.purposeId,
      themeId: wordRevisions.themeId,
      contentHash: wordRevisions.contentHash,
      creationMethod: wordRevisions.creationMethod,
      wordArchivedAt: words.archivedAt,
      approvedGenerationSchemeId: wordRevisions.approvedGenerationSchemeId,
      contentStandardKey: wordRevisions.contentStandardKey,
      contentStandardVersion: wordRevisions.contentStandardVersion,
    })
    .from(wordRevisions)
    .innerJoin(words, eq(words.id, wordRevisions.wordId))
    .innerJoin(contentThemes, eq(contentThemes.id, wordRevisions.themeId))
    .where(inArray(wordRevisions.id, uniqueIds))
    .orderBy(asc(wordRevisions.id))
  const latestRows =
    rows.length === 0
      ? []
      : await handle
          .select({
            id: wordRevisions.id,
            wordId: wordRevisions.wordId,
            purposeId: wordRevisions.purposeId,
            themeId: wordRevisions.themeId,
          })
          .from(wordRevisions)
          .where(
            inArray(
              wordRevisions.wordId,
              rows.map((row) => row.wordId),
            ),
          )
          .orderBy(desc(wordRevisions.revisionNumber))
  const latestByWord = new Map<string, string>()
  for (const row of latestRows) {
    const key = `${row.wordId}:${row.purposeId}:${row.themeId}`
    if (!latestByWord.has(key)) latestByWord.set(key, row.id)
  }
  const moduleCounts = await handle
    .select({ revisionId: revisionContentModules.wordRevisionId })
    .from(revisionContentModules)
    .where(inArray(revisionContentModules.wordRevisionId, uniqueIds))
  const withModules = new Set(moduleCounts.map((row) => row.revisionId))

  const packages =
    options.preloadedPackages ?? (await loadRevisionContentPackages(uniqueIds, handle))
  const rowsById = new Map(rows.map((row) => [row.id, row]))
  // Preserve per-Revision projection errors rather than rejecting the whole batch.
  const projectionIds = uniqueIds.filter((id) => rowsById.has(id) && packages.get(id))
  const snapshots = await buildReleaseContentSnapshots(projectionIds, handle, {
    requireApproved: false,
  })
  for (const revisionId of uniqueIds) {
    const row = rowsById.get(revisionId)
    const reasons: ReviewReadinessReasonCode[] = []
    if (!row) {
      result.set(revisionId, {
        revisionId,
        ready: false,
        hasGeneratedContent: false,
        contentHash: null,
        reasons: ['revision_not_found'],
      })
      continue
    }
    if (latestByWord.get(`${row.wordId}:${row.purposeId}:${row.themeId}`) !== row.id)
      reasons.push('revision_not_latest')
    if (row.wordArchivedAt) reasons.push('word_archived')
    if (
      (row.creationMethod === 'agent' && !row.approvedGenerationSchemeId) ||
      !row.contentStandardKey ||
      !row.contentStandardVersion
    ) {
      reasons.push('frozen_contract_missing')
    }
    if (!withModules.has(row.id)) reasons.push('content_missing')
    const content = packages.get(row.id) ?? null
    if (!content) {
      if (withModules.has(row.id)) reasons.push('content_schema_invalid')
    } else {
      const computedHash = revisionContentHash(
        content.packageValue.contentStandardRef,
        content.packageValue.modules,
      )
      if (!row.contentHash || computedHash !== row.contentHash)
        reasons.push('content_hash_mismatch')
      try {
        projectContentPackageV2ToAdminDto(content.packageValue)
        const snapshot = snapshots.get(row.id)
        if (!snapshot || 'error' in snapshot)
          throw snapshot?.error ?? new TypeError('Revision 题目投影不完整')
      } catch {
        reasons.push('client_projection_invalid')
      }
    }
    const uniqueReasons = [...new Set(reasons)]
    result.set(row.id, {
      revisionId: row.id,
      ready: uniqueReasons.length === 0,
      hasGeneratedContent: Boolean(content),
      contentHash: row.contentHash,
      reasons: uniqueReasons,
    })
  }
  return result
}
