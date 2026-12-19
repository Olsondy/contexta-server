import { and, desc, eq, ilike, isNotNull, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  contentSources,
  contentThemeScopeRevisions,
  contentThemes,
  learningPurposes,
  wordbooks,
} from '@/db/schema'
import { appendAuditLog, type DbHandle, type DbTransaction } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import { type ContentActor, ContentServiceError } from './service-contracts'
import { ORIGINAL_CONTENT_SOURCE_NAME } from './source-policy'
import { lockThemeName, normalizeThemeName } from './theme-name'
import { escapeLike } from './word-rules'

const sceneSchema = z.string().trim().min(1).max(200)
const scopeInputSchema = z.object({
  scenes: z.array(sceneSchema).min(1).max(40),
  description: z.string().trim().max(1000).optional(),
})
const themeInputSchema = scopeInputSchema.extend({
  name: z.string().trim().min(1, '请填写主题名称').max(80, '主题名称最多 80 个字'),
})

export type ThemeInput = z.infer<typeof themeInputSchema>
export type ThemeScopeInput = z.infer<typeof scopeInputSchema>
export type ContentScope = {
  wordId: string
  purposeId: string
  themeId: string
}
export type FrozenContentScope = ContentScope & { themeScopeRevisionId: string }

function assertPermission(actor: ContentActor, permission: 'read' | 'create' | 'update') {
  if (!hasAdminPermission(actor.role, { content: [permission] })) {
    throw new ContentServiceError('当前角色无权操作内容主题', 'INSUFFICIENT_PERMISSION')
  }
}

function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input)
  if (!result.success) {
    throw new ContentServiceError(
      '请检查主题名称和场景范围',
      'VALIDATION_FAILED',
      z.flattenError(result.error).fieldErrors as Record<string, string[]>,
    )
  }
  return result.data
}

async function lockSource(sourceId: string | null, tx: DbTransaction) {
  if (!sourceId) throw new ContentServiceError('内容来源不存在', 'NOT_FOUND')
  const [source] = await tx
    .select()
    .from(contentSources)
    .where(eq(contentSources.id, sourceId))
    .for('share')
  if (!source) throw new ContentServiceError('内容来源不存在', 'NOT_FOUND')
  if (source.archivedAt || !source.licenseNote.trim()) {
    throw new ContentServiceError('内容来源不可用', 'INVALID_STATE')
  }
  return source
}

/** A duplicate name gets a field error rather than a raw unique-index violation. */
async function assertThemeNameFree(
  normalizedName: string,
  tx: DbTransaction,
  exceptThemeId?: string,
) {
  const holder = await lockThemeName(tx, normalizedName)
  if (holder && holder !== exceptThemeId)
    throw new ContentServiceError('已有同名主题', 'CONFLICT', { name: ['已有同名主题'] })
}

/** Called by an explicit creation/confirmation transaction, never by a read query. */
export async function ensureOriginalContentSource(actor: ContentActor, tx: DbTransaction) {
  assertPermission(actor, 'create')
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended('content-source:original', 0))`,
  )
  const [existing] = await tx
    .select()
    .from(contentSources)
    .where(eq(contentSources.name, ORIGINAL_CONTENT_SOURCE_NAME))
    .for('share')
  if (existing) return lockSource(existing.id, tx)
  const [source] = await tx
    .insert(contentSources)
    .values({
      name: ORIGINAL_CONTENT_SOURCE_NAME,
      kind: 'manual',
      licenseNote: '自主创作的词汇阅读与练习内容。',
      createdByAdminUserId: actor.adminUserId,
    })
    .returning()
  if (!source) throw new ContentServiceError('无法创建内容来源', 'INVALID_STATE')
  await appendAuditLog(
    actor,
    {
      action: 'content_source.created',
      targetType: 'content_source',
      targetId: source.id,
      metadata: { source: 'original_content' },
    },
    tx,
  )
  return source
}

export async function createContentTheme(
  input: ThemeInput,
  actor: ContentActor,
  transaction?: DbTransaction,
) {
  assertPermission(actor, 'create')
  const parsed = parse(themeInputSchema, input)
  const run = async (tx: DbTransaction) => {
    const normalizedName = normalizeThemeName(parsed.name)
    await assertThemeNameFree(normalizedName, tx)
    const [theme] = await tx
      .insert(contentThemes)
      .values({
        name: parsed.name,
        normalizedName,
        description: parsed.description,
        createdByAdminUserId: actor.adminUserId,
      })
      .returning()
    if (!theme) throw new ContentServiceError('无法创建内容主题', 'INVALID_STATE')
    const [scope] = await tx
      .insert(contentThemeScopeRevisions)
      .values({
        themeId: theme.id,
        revisionNumber: 1,
        scenes: [...new Set(parsed.scenes)],
        description: parsed.description,
        createdByAdminUserId: actor.adminUserId,
      })
      .returning()
    if (!scope) throw new ContentServiceError('无法保存主题范围', 'INVALID_STATE')
    await appendAuditLog(
      actor,
      {
        action: 'content_theme.created',
        targetType: 'content_theme',
        targetId: theme.id,
        metadata: { scopeRevisionId: scope.id, revisionNumber: 1 },
      },
      tx,
    )
    return { ...theme, scope }
  }
  return transaction ? run(transaction) : db.transaction(run)
}

export async function getContentTheme(themeId: string, actor: ContentActor, handle: DbHandle = db) {
  assertPermission(actor, 'read')
  const [theme] = await handle.select().from(contentThemes).where(eq(contentThemes.id, themeId))
  if (!theme) return null
  const [scope] = await handle
    .select()
    .from(contentThemeScopeRevisions)
    .where(eq(contentThemeScopeRevisions.themeId, themeId))
    .orderBy(desc(contentThemeScopeRevisions.revisionNumber))
    .limit(1)
  if (!scope) throw new ContentServiceError('主题缺少场景范围', 'INVALID_STATE')
  return { ...theme, scope }
}

/** Existing content keeps its theme identity even after archival. */
export async function lockThemeForExistingContent(
  themeId: string,
  actor: ContentActor,
  tx: DbTransaction,
) {
  assertPermission(actor, 'create')
  const [theme] = await tx
    .select()
    .from(contentThemes)
    .where(eq(contentThemes.id, themeId))
    .for('share')
  if (!theme) throw new ContentServiceError('内容主题不存在', 'NOT_FOUND')
  return getContentTheme(themeId, actor, tx)
}

export async function lockThemeForNewUse(themeId: string, actor: ContentActor, tx: DbTransaction) {
  const theme = await lockThemeForExistingContent(themeId, actor, tx)
  if (theme?.archivedAt) throw new ContentServiceError('内容主题已归档', 'INVALID_STATE')
  return theme
}

export async function appendContentThemeScope(
  themeId: string,
  expectedScopeRevisionId: string,
  input: ThemeScopeInput,
  actor: ContentActor,
) {
  assertPermission(actor, 'update')
  const parsed = parse(scopeInputSchema, input)
  return db.transaction((tx) =>
    appendScopeInTransaction(themeId, expectedScopeRevisionId, parsed, actor, tx),
  )
}

async function appendScopeInTransaction(
  themeId: string,
  expectedScopeRevisionId: string,
  parsed: ThemeScopeInput,
  actor: ContentActor,
  tx: DbTransaction,
) {
  const [theme] = await tx
    .select()
    .from(contentThemes)
    .where(eq(contentThemes.id, themeId))
    .for('update')
  if (!theme) throw new ContentServiceError('内容主题不存在', 'NOT_FOUND')
  if (theme.archivedAt) throw new ContentServiceError('内容主题已归档', 'INVALID_STATE')
  const current = await getContentTheme(themeId, actor, tx)
  if (!current || current.scope.id !== expectedScopeRevisionId) {
    throw new ContentServiceError('主题范围已更新，请刷新后重试', 'CONFLICT')
  }
  if (!current.scope.scenes.every((scene) => parsed.scenes.includes(scene)))
    throw new ContentServiceError('扩展范围须保留已有场景；不同主题请新建', 'VALIDATION_FAILED')
  const [scope] = await tx
    .insert(contentThemeScopeRevisions)
    .values({
      themeId,
      revisionNumber: current.scope.revisionNumber + 1,
      scenes: [...new Set(parsed.scenes)],
      description: parsed.description,
      createdByAdminUserId: actor.adminUserId,
    })
    .returning()
  if (!scope) throw new ContentServiceError('无法保存主题范围', 'INVALID_STATE')
  await tx.update(contentThemes).set({ updatedAt: new Date() }).where(eq(contentThemes.id, themeId))
  await appendAuditLog(
    actor,
    {
      action: 'content_theme.scope_appended',
      targetType: 'content_theme',
      targetId: themeId,
      metadata: { previousScopeRevisionId: expectedScopeRevisionId, scopeRevisionId: scope.id },
    },
    tx,
  )
  return scope
}

const updateThemeSchema = z.object({
  name: z.string().trim().min(1, '请填写主题名称').max(80, '主题名称最多 80 个字'),
  expectedScopeRevisionId: z.uuid(),
  /** Scenes to add; the field is named like the form's so errors land on it. */
  scenes: z.array(sceneSchema).max(40),
})

/**
 * Renames a theme and appends scenes in one transaction, so a save never half applies. Added
 * scenes extend the current scope; existing scenes cannot be removed (ADR 0091).
 */
export async function updateContentTheme(
  themeId: string,
  input: z.input<typeof updateThemeSchema>,
  actor: ContentActor,
) {
  assertPermission(actor, 'update')
  const parsed = parse(updateThemeSchema, input)
  return db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ archivedAt: contentThemes.archivedAt })
      .from(contentThemes)
      .where(eq(contentThemes.id, themeId))
      .for('update')
    if (!locked) throw new ContentServiceError('内容主题不存在', 'NOT_FOUND')
    if (locked.archivedAt) throw new ContentServiceError('内容主题已归档', 'INVALID_STATE')
    const current = await getContentTheme(themeId, actor, tx)
    if (!current) throw new ContentServiceError('内容主题不存在', 'NOT_FOUND')
    // Checked even when nothing changes, so a stale form never reports a silent success.
    if (current.scope.id !== parsed.expectedScopeRevisionId)
      throw new ContentServiceError('主题范围已更新，请刷新后重试', 'CONFLICT')
    const added = [...new Set(parsed.scenes)].filter(
      (scene) => !current.scope.scenes.includes(scene),
    )
    const scenes = [...current.scope.scenes, ...added]
    if (added.length > 0 && !scopeInputSchema.shape.scenes.safeParse(scenes).success)
      throw new ContentServiceError('场景最多 40 个', 'VALIDATION_FAILED', {
        scenes: ['场景最多 40 个'],
      })
    if (parsed.name !== current.name) await renameInTransaction(themeId, parsed.name, actor, tx)
    if (added.length > 0)
      await appendScopeInTransaction(themeId, parsed.expectedScopeRevisionId, { scenes }, actor, tx)
  })
}

export async function renameContentTheme(themeId: string, name: string, actor: ContentActor) {
  assertPermission(actor, 'update')
  const parsedName = parse(z.string().trim().min(1).max(80), name)
  return db.transaction((tx) => renameInTransaction(themeId, parsedName, actor, tx))
}

async function renameInTransaction(
  themeId: string,
  parsedName: string,
  actor: ContentActor,
  tx: DbTransaction,
) {
  const [theme] = await tx
    .select()
    .from(contentThemes)
    .where(eq(contentThemes.id, themeId))
    .for('update')
  if (!theme) throw new ContentServiceError('内容主题不存在', 'NOT_FOUND')
  if (theme.archivedAt) throw new ContentServiceError('内容主题已归档，请先恢复', 'INVALID_STATE')
  const normalizedName = normalizeThemeName(parsedName)
  await assertThemeNameFree(normalizedName, tx, themeId)
  await tx
    .update(contentThemes)
    .set({ name: parsedName, normalizedName, updatedAt: new Date() })
    .where(eq(contentThemes.id, themeId))
  await appendAuditLog(
    actor,
    {
      action: 'content_theme.renamed',
      targetType: 'content_theme',
      targetId: themeId,
      metadata: { previousName: theme.name, name: parsedName },
    },
    tx,
  )
}

export async function setContentThemeArchived(
  themeId: string,
  archived: boolean,
  actor: ContentActor,
) {
  assertPermission(actor, 'update')
  return db.transaction((tx) => setArchivedInTransaction(themeId, archived, actor, tx))
}

async function setArchivedInTransaction(
  themeId: string,
  archived: boolean,
  actor: ContentActor,
  tx: DbTransaction,
) {
  const [theme] = await tx
    .select()
    .from(contentThemes)
    .where(eq(contentThemes.id, themeId))
    .for('update')
  if (!theme) throw new ContentServiceError('内容主题不存在', 'NOT_FOUND')
  if (Boolean(theme.archivedAt) === archived) return
  await tx
    .update(contentThemes)
    .set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() })
    .where(eq(contentThemes.id, themeId))
  await appendAuditLog(
    actor,
    {
      action: archived ? 'content_theme.archived' : 'content_theme.restored',
      targetType: 'content_theme',
      targetId: themeId,
    },
    tx,
  )
}

export async function listContentThemes(input: { includeArchived?: boolean }, actor: ContentActor) {
  assertPermission(actor, 'read')
  const themes = await db
    .select()
    .from(contentThemes)
    .where(input.includeArchived ? undefined : isNull(contentThemes.archivedAt))
    .orderBy(contentThemes.name, contentThemes.id)
  return themes
}

export async function listContentThemeOptions(
  actor: ContentActor,
  input: { includeArchived?: boolean } = {},
) {
  assertPermission(actor, 'read')
  const rows = await db
    .select({ id: contentThemes.id, name: contentThemes.name })
    .from(contentThemes)
    .where(input.includeArchived ? undefined : isNull(contentThemes.archivedAt))
    .orderBy(contentThemes.name, contentThemes.id)
  const scopes = await db
    .select()
    .from(contentThemeScopeRevisions)
    .orderBy(desc(contentThemeScopeRevisions.revisionNumber))
  return rows.map((theme) => ({
    id: theme.id,
    name: theme.name,
    scenes: scopes.find((scope) => scope.themeId === theme.id)?.scenes ?? [],
    scopeRevisionId: scopes.find((scope) => scope.themeId === theme.id)?.id ?? '',
  }))
}

export async function listThemesForAdmin(
  input: { query?: string; archived: 'active' | 'archived' | 'all' },
  actor: ContentActor,
) {
  assertPermission(actor, 'read')
  const latestScopes = db
    .selectDistinctOn([contentThemeScopeRevisions.themeId])
    .from(contentThemeScopeRevisions)
    .orderBy(contentThemeScopeRevisions.themeId, desc(contentThemeScopeRevisions.revisionNumber))
    .as('latest_scopes')
  const themes = await db
    .select({
      id: contentThemes.id,
      name: contentThemes.name,
      archivedAt: contentThemes.archivedAt,
      updatedAt: contentThemes.updatedAt,
      scope: {
        id: latestScopes.id,
        revisionNumber: latestScopes.revisionNumber,
        scenes: latestScopes.scenes,
      },
    })
    .from(contentThemes)
    .innerJoin(latestScopes, eq(latestScopes.themeId, contentThemes.id))
    .where(
      and(
        input.query?.trim()
          ? ilike(contentThemes.name, `%${escapeLike(input.query.trim())}%`)
          : undefined,
        input.archived === 'all'
          ? undefined
          : input.archived === 'archived'
            ? isNotNull(contentThemes.archivedAt)
            : isNull(contentThemes.archivedAt),
      ),
    )
    .orderBy(desc(contentThemes.createdAt), contentThemes.id)
  const books = await db
    .select({
      id: wordbooks.id,
      name: wordbooks.name,
      themeId: wordbooks.themeId,
      purposeName: learningPurposes.name,
    })
    .from(wordbooks)
    .innerJoin(learningPurposes, eq(learningPurposes.id, wordbooks.purposeId))
    .where(isNull(wordbooks.archivedAt))
    .orderBy(wordbooks.createdAt, wordbooks.id)
  const byTheme = new Map<string, { id: string; name: string; purposeName: string }[]>()
  for (const { themeId, ...book } of books) {
    const group = byTheme.get(themeId) ?? []
    group.push(book)
    byTheme.set(themeId, group)
  }
  return themes.map((theme) => ({ ...theme, wordbooks: byTheme.get(theme.id) ?? [] }))
}
