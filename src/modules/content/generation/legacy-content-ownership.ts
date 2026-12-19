import { and, eq } from 'drizzle-orm'
import { db } from '@/db/client'
import {
  auditLogs,
  contentThemeScopeRevisions,
  contentThemes,
  generationBatches,
  generationBatchPurposes,
  learningPurposes,
} from '@/db/schema'
import type { DbHandle } from '@/modules/audit/service'
import { ContentServiceError } from '@/modules/content/service-contracts'
import { frozenThemeOwnershipV2Schema } from './approved-scheme-contracts'
import type { GenerationInput } from './contracts'

/**
 * Old snapshots never claimed a theme. Only an explicitly audited migration of their exact
 * execution group may supply one. The original Scheme/Run and its hash remain unchanged.
 */
export async function resolveLegacyContentOwnership(input: GenerationInput, handle: DbHandle = db) {
  const [row] = await handle
    .select({
      group: generationBatchPurposes,
      batch: generationBatches,
      purpose: learningPurposes,
      theme: contentThemes,
      scope: contentThemeScopeRevisions,
    })
    .from(generationBatchPurposes)
    .innerJoin(
      generationBatches,
      eq(generationBatches.id, generationBatchPurposes.generationBatchId),
    )
    .innerJoin(learningPurposes, eq(learningPurposes.id, generationBatchPurposes.purposeId))
    .innerJoin(contentThemes, eq(contentThemes.id, generationBatchPurposes.themeId))
    .innerJoin(
      contentThemeScopeRevisions,
      and(
        eq(contentThemeScopeRevisions.id, generationBatchPurposes.themeScopeRevisionId),
        eq(contentThemeScopeRevisions.themeId, contentThemes.id),
      ),
    )
    .where(eq(generationBatchPurposes.id, input.batch.purposeGroupId))
  if (
    !row ||
    row.batch.id !== input.batch.generationBatchId ||
    row.batch.approvedGenerationSchemeId !== input.scheme.approvedGenerationSchemeId ||
    row.group.selectionSnapshotId !== input.batch.selectionSnapshotId ||
    row.group.selectionSnapshotId !== input.execution.selectionSnapshotId ||
    row.purpose.code !== input.scheme.targetPurposes[0] ||
    !input.scheme.contentRules.scenes.every((scene) => row.scope.scenes.includes(scene))
  )
    throw new ContentServiceError('历史任务的主题映射缺失或不一致，不能继续生成', 'INVALID_STATE')

  const mappings = await handle
    .select({ id: auditLogs.id, metadata: auditLogs.metadata })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.action, 'generation_batch_purpose.ownership_migrated'),
        eq(auditLogs.targetType, 'generation_batch_purpose'),
        eq(auditLogs.targetId, row.group.id),
      ),
    )
  const matching = mappings.filter(({ metadata }) => {
    const after = metadata.after as Record<string, unknown> | undefined
    return (
      typeof metadata.migration === 'string' &&
      metadata.approvedSchemeId === input.scheme.approvedGenerationSchemeId &&
      metadata.purposeId === row.group.purposeId &&
      metadata.wordbookId === row.group.wordbookId &&
      after?.themeId === row.theme.id &&
      after.themeScopeRevisionId === row.scope.id
    )
  })
  const [mapping] = matching
  if (mappings.length !== 1 || matching.length !== 1 || !mapping)
    throw new ContentServiceError(
      '历史任务尚无唯一且可追溯的主题迁移记录，请先处理归属',
      'INVALID_STATE',
    )
  // Retrying a run is existing content: an archived theme does not block it (ADR 0113).

  return {
    mappingAuditId: mapping.id,
    theme: frozenThemeOwnershipV2Schema.parse({
      themeId: row.theme.id,
      themeScopeRevisionId: row.scope.id,
      name: row.theme.name,
      scenes: row.scope.scenes,
    }),
  }
}
