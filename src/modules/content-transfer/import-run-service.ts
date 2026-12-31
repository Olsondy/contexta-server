import 'server-only'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  contentTransferImportDetails,
  contentTransferPackages,
  contentTransferPreviews,
  contentTransferRuns,
} from '@/db/schema'
import { tryImportTransactionLock } from './import-lock'
import { checkRunScope, importScope, reconcileInboundRuns } from './import-repository'
import type { ImportBookResult, ImportRunData } from './import-run-contracts'
import { importChoiceSchema } from './import-run-contracts'
import {
  finishImportRun,
  hasUnimportedBooks,
  importRunScope,
  latestImportRun,
} from './import-run-repository'
import { type ImportActor, requireImport, withUpload } from './import-service'
import { launchTransferProcess } from './launch'
import { ContentUploadError } from './multipart'

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

async function checkedPackage(
  tx: Transaction,
  packageId: string,
  environment: ReturnType<typeof requireImport>,
) {
  const [check] = await tx
    .select({
      id: contentTransferRuns.id,
      status: contentTransferRuns.status,
      createdAt: contentTransferRuns.createdAt,
    })
    .from(contentTransferRuns)
    .where(and(checkRunScope(environment), eq(contentTransferRuns.packageId, packageId)))
    .orderBy(desc(contentTransferRuns.createdAt), desc(contentTransferRuns.id))
    .limit(1)
  const [pkg] = await tx
    .select({ sha256: contentTransferPackages.sha256 })
    .from(contentTransferPackages)
    .where(and(importScope(environment), eq(contentTransferPackages.id, packageId)))
    .limit(1)
  if (check?.status !== 'succeeded' || !pkg?.sha256)
    throw new ContentUploadError('请先检查内容包并打开预览。')
  return { checkId: check.id, sha256: pkg.sha256, checkedAt: check.createdAt }
}

async function reserveRun(
  tx: Transaction,
  packageId: string,
  actor: ImportActor,
  kind: 'plan' | 'import',
  data: ImportRunData,
) {
  if (!(await tryImportTransactionLock(tx)))
    throw new ContentUploadError('目标环境已有导入正在运行，请稍后再试。')
  const [run] = await tx
    .insert(contentTransferRuns)
    .values({ packageId, kind })
    .onConflictDoNothing()
    .returning({ id: contentTransferRuns.id })
  if (!run) throw new ContentUploadError('已有内容包正在检查或导入，请稍后再试。')
  await tx
    .insert(contentTransferImportDetails)
    .values({ runId: run.id, actorId: actor.adminUserId, data })
  return run.id
}

async function launch(kind: 'plan' | 'import', runId: string) {
  try {
    await launchTransferProcess('import', runId)
  } catch {
    await db.transaction((tx) =>
      finishImportRun(tx, runId, kind, 'failed', '无法开始处理，请重试。'),
    )
  }
  return { runId }
}

export async function prepareContentImport(id: string, input: unknown, actor: ImportActor) {
  const environment = requireImport(actor)
  const selection = importChoiceSchema.parse(input)
  if (new Set(selection.map(({ code }) => code)).size !== selection.length)
    throw new ContentUploadError('请选择要导入的词本。')
  await reconcileInboundRuns(environment)
  const runId = await withUpload(id, actor, async ({ tx, packageId }) => {
    const checked = await checkedPackage(tx, packageId, environment)
    const [previous] = await latestImportRun(packageId, environment, tx)
    // The books left out of a finished import need a comparison made after it.
    if (previous?.status === 'succeeded' && previous.createdAt >= checked.checkedAt)
      throw new ContentUploadError('内容包已导入，请重新对比剩余词本。')
    const books = await tx
      .select({
        code: contentTransferPreviews.bookCode,
        targetDigest: sql<string | null>`${contentTransferPreviews.preview}->>'targetDigest'`,
        skipped: sql<string[]>`array(select entry->>'id' from
        jsonb_array_elements(${contentTransferPreviews.preview}->'words') entry
        where entry->>'outcome' = 'skippedChanged')`,
      })
      .from(contentTransferPreviews)
      .where(
        and(
          eq(contentTransferPreviews.packageId, packageId),
          inArray(
            contentTransferPreviews.bookCode,
            selection.map(({ code }) => code),
          ),
        ),
      )
    const byCode = new Map(books.map((book) => [book.code, book]))
    const completed = previous?.data.books.filter((book) => book.actual) ?? []
    for (const choice of selection) {
      const preview = byCode.get(choice.code)
      if (!preview?.targetDigest) throw new ContentUploadError('请重新对比后再导入。')
      if (completed.some(({ code }) => code === choice.code))
        throw new ContentUploadError('所选词本已完成，请选择剩余词本。')
      if (choice.forceRevisionIds.some((word) => !preview.skipped.includes(word)))
        throw new ContentUploadError('只能选择已跳过的词条。')
    }
    return reserveRun(tx, packageId, actor, 'plan', {
      checkId: checked.checkId,
      sha256: checked.sha256,
      selection,
      books: [],
    })
  })
  return launch('plan', runId)
}

export async function readContentImportPlan(id: string, planId: string, actor: ImportActor) {
  const environment = requireImport(actor)
  const packageId = z.uuid().parse(id)
  const runId = z.uuid().parse(planId)
  await reconcileInboundRuns(environment)
  const [plan] = await db
    .select({
      status: contentTransferRuns.status,
      reason: contentTransferRuns.failureReason,
      totals: sql<ImportRunData['totals']>`${contentTransferImportDetails.data}->'totals'`,
      needsPreview: sql<boolean>`coalesce((${contentTransferImportDetails.data}->>'needsPreview')::boolean, false)`,
    })
    .from(contentTransferRuns)
    .innerJoin(contentTransferImportDetails, eq(contentTransferImportDetails.runId, runId))
    .where(
      and(
        importRunScope(environment, 'plan'),
        eq(contentTransferRuns.packageId, packageId),
        eq(contentTransferRuns.id, runId),
        eq(contentTransferImportDetails.actorId, actor.adminUserId),
      ),
    )
  return plan ?? null
}

export async function confirmContentImport(id: string, plan: string, actor: ImportActor) {
  const environment = requireImport(actor)
  const planId = z.uuid().parse(plan)
  await reconcileInboundRuns(environment)
  const runId = await withUpload(id, actor, async ({ tx, packageId }) => {
    const checked = await checkedPackage(tx, packageId, environment)
    const [ready] = await tx
      .select({ data: contentTransferImportDetails.data, createdAt: contentTransferRuns.createdAt })
      .from(contentTransferRuns)
      .innerJoin(
        contentTransferImportDetails,
        eq(contentTransferImportDetails.runId, contentTransferRuns.id),
      )
      .where(
        and(
          importRunScope(environment, 'plan'),
          eq(contentTransferRuns.packageId, packageId),
          eq(contentTransferRuns.id, planId),
          eq(contentTransferRuns.status, 'succeeded'),
          eq(contentTransferImportDetails.actorId, actor.adminUserId),
        ),
      )
    if (
      !ready?.data.totals ||
      ready.data.checkId !== checked.checkId ||
      ready.data.sha256 !== checked.sha256
    )
      throw new ContentUploadError('确认已过期，请重新对比。')
    const [previous] = await latestImportRun(packageId, environment, tx)
    if (previous && previous.createdAt >= ready.createdAt)
      throw new ContentUploadError('此确认已使用，请查看导入结果。')
    const completed = previous?.data.books.filter(({ actual }) => actual) ?? []
    return reserveRun(tx, packageId, actor, 'import', {
      ...ready.data,
      books: [...completed, ...ready.data.books],
    })
  })
  return launch('import', runId)
}

export async function resumeContentImport(id: string, actor: ImportActor) {
  const environment = requireImport(actor)
  await reconcileInboundRuns(environment)
  const runId = await withUpload(id, actor, async ({ tx, packageId }) => {
    const checked = await checkedPackage(tx, packageId, environment)
    const [previous] = await latestImportRun(packageId, environment, tx)
    if (!previous || (previous.status !== 'failed' && previous.status !== 'interrupted'))
      throw new ContentUploadError('当前导入无法继续。')
    const { data } = previous
    if (data.needsUpload) throw new ContentUploadError('内容包校验失败，请重新上传。')
    if (data.needsPreview || checked.checkId !== data.checkId || checked.sha256 !== data.sha256)
      throw new ContentUploadError('线上内容已变化，请重新对比。')
    const books: ImportBookResult[] = data.books.map(({ failure: _failure, ...book }) => book)
    return reserveRun(tx, packageId, actor, 'import', {
      ...data,
      books,
      currentBook: undefined,
      stage: undefined,
    })
  })
  return launch('import', runId)
}

export async function readLatestContentImport(id: string, actor: ImportActor) {
  const environment = requireImport(actor)
  if (!z.uuid().safeParse(id).success) return null
  await reconcileInboundRuns(environment)
  const [run] = await latestImportRun(id, environment)
  if (!run) return null
  return { ...run, hasRemaining: await hasUnimportedBooks(id, run.data) }
}
