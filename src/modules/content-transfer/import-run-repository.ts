import 'server-only'
import { and, desc, eq, inArray, notInArray, or } from 'drizzle-orm'
import type { ServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import {
  auditLogs,
  contentTransferImportDetails,
  contentTransferPreviews,
  contentTransferRuns,
} from '@/db/schema'
import { tryImportTransactionLock } from './import-lock'
import type { ImportRunData } from './import-run-contracts'
import {
  activeRunStatuses,
  interruptStaleRuns,
  staleRunFilter,
  transferRunScope,
} from './run-lifecycle'

type Environment = ServerEnvironment['APP_ENV']
type Handle = Pick<typeof db, 'select' | 'update' | 'insert'>

export function importRunScope(environment: Environment, kind: 'plan' | 'import') {
  return transferRunScope(environment, 'import', kind)
}

export function latestImportRun(
  packageId: string,
  environment: Environment,
  handle: Pick<typeof db, 'select'> = db,
) {
  return handle
    .select({
      id: contentTransferRuns.id,
      status: contentTransferRuns.status,
      failureReason: contentTransferRuns.failureReason,
      progress: contentTransferRuns.progress,
      createdAt: contentTransferRuns.createdAt,
      completedAt: contentTransferRuns.completedAt,
      data: contentTransferImportDetails.data,
    })
    .from(contentTransferRuns)
    .innerJoin(
      contentTransferImportDetails,
      eq(contentTransferImportDetails.runId, contentTransferRuns.id),
    )
    .where(and(importRunScope(environment, 'import'), eq(contentTransferRuns.packageId, packageId)))
    .orderBy(desc(contentTransferRuns.createdAt), desc(contentTransferRuns.id))
    .limit(1)
}

/** Previewed wordbooks that no import of this package has finished yet. */
export async function hasUnimportedBooks(
  packageId: string,
  data: ImportRunData,
  handle: Pick<typeof db, 'select'> = db,
) {
  const completed = data.books.filter(({ actual }) => actual).map(({ code }) => code)
  const [book] = await handle
    .select({ code: contentTransferPreviews.bookCode })
    .from(contentTransferPreviews)
    .where(
      and(
        eq(contentTransferPreviews.packageId, packageId),
        notInArray(contentTransferPreviews.bookCode, completed),
      ),
    )
    .limit(1)
  return book !== undefined
}

export async function recordImportOutcome(
  tx: Handle,
  runId: string,
  status: 'succeeded' | 'failed' | 'interrupted',
  reason?: string,
  needsPreview = false,
  needsUpload = false,
) {
  const [record] = await tx
    .select()
    .from(contentTransferImportDetails)
    .where(eq(contentTransferImportDetails.runId, runId))
  if (!record) throw new Error('Missing content import details')
  const data = record.data
  if (reason && data.currentBook !== undefined) {
    const book = data.books.find(({ code }) => code === data.currentBook)
    if (book && !book.actual) {
      book.failure = reason
      await tx.insert(auditLogs).values({
        actorAdminUserId: record.actorId,
        action: 'content.migration_wordbook_imported',
        targetType: 'content_migration',
        targetId: runId,
        metadata: { wordbookCode: book.code || null, status, failureReason: reason },
      })
    }
  }
  await tx
    .update(contentTransferImportDetails)
    .set({ data: { ...data, needsPreview, needsUpload } })
    .where(eq(contentTransferImportDetails.runId, runId))
  await tx.insert(auditLogs).values({
    actorAdminUserId: record.actorId,
    action: 'content.migration_imported',
    targetType: 'content_migration',
    targetId: runId,
    metadata: {
      status,
      failureReason: reason,
      checkId: data.checkId,
      sha256: data.sha256,
      selection: data.selection,
      books: data.books.map(({ code, expected, actual, failure }) => ({
        code,
        expected,
        actual,
        failure,
      })),
    },
  })
}

export async function finishImportRun(
  tx: Handle,
  runId: string,
  kind: 'plan' | 'import',
  status: 'succeeded' | 'failed',
  reason?: string,
  needsPreview = false,
  needsUpload = false,
) {
  const [run] = await tx
    .update(contentTransferRuns)
    .set({
      status,
      failureReason: reason,
      completedAt: new Date(),
      progress: status === 'succeeded' ? 100 : undefined,
    })
    .where(
      and(
        eq(contentTransferRuns.id, runId),
        inArray(contentTransferRuns.status, [...activeRunStatuses]),
      ),
    )
    .returning({ id: contentTransferRuns.id })
  if (run && kind === 'import')
    await recordImportOutcome(tx, runId, status, reason, needsPreview, needsUpload)
}

export async function interruptExpiredImports(environment: Environment) {
  if (environment === 'local') return []
  const [stale] = await db
    .select({ id: contentTransferRuns.id })
    .from(contentTransferRuns)
    .where(
      and(
        or(importRunScope(environment, 'import'), importRunScope(environment, 'plan')),
        staleRunFilter(),
      ),
    )
    .limit(1)
  if (!stale) return []
  return db.transaction(async (tx) => {
    // Only a lock holder can know that a stale heartbeat belongs to a stopped process.
    if (!(await tryImportTransactionLock(tx))) return []
    const reason = '导入已中断，可以继续处理剩余词本。'
    const imports = await interruptStaleRuns(importRunScope(environment, 'import'), reason, tx)
    for (const run of imports) await recordImportOutcome(tx, run.id, 'interrupted', reason)
    const plans = await interruptStaleRuns(
      importRunScope(environment, 'plan'),
      '确认计算已中断，请重试。',
      tx,
    )
    return [...imports, ...plans]
  })
}

export function saveImportData(
  handle: Pick<typeof db, 'update'>,
  runId: string,
  data: ImportRunData,
) {
  return handle
    .update(contentTransferImportDetails)
    .set({ data })
    .where(eq(contentTransferImportDetails.runId, runId))
}
