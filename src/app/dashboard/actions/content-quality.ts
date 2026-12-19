'use server'

import { z } from 'zod'
import { logger } from '@/lib/logger'
import { requireAdminPermission } from '@/modules/auth/service'
import { loadRevisionQualityReport } from '@/modules/content/quality/report-service'
import type { QualityReportResult } from '@/modules/content/quality/report-view'

/** Read-only action. No revalidation, inspection, grading, model call or persistence. */
export async function readContentQualityReportAction(
  wordId: string,
  revisionId: string,
): Promise<QualityReportResult> {
  const session = await requireAdminPermission({ content: ['read'] })
  if (!z.uuid().safeParse(wordId).success || !z.uuid().safeParse(revisionId).success)
    return { status: 'error' }
  try {
    return await loadRevisionQualityReport(wordId, revisionId, {
      adminUserId: session.user.id,
      role: session.user.role,
    })
  } catch (error) {
    logger.warn({ err: error, revisionId }, 'Content quality report read failed')
    return { status: 'error' }
  }
}
