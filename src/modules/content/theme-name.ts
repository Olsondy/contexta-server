import { type SQL, sql } from 'drizzle-orm'
import { contentThemes } from '@/db/schema/content'

/**
 * Theme names are unique across all themes (ADR 0113). Every writer of a theme name — the
 * theme service and the content migration import — goes through this module so the
 * normalization, the advisory lock key and the duplicate lookup cannot drift apart. It imports
 * no database client, so scripts with their own connection can use it.
 */
export { normalizeThemeName } from './theme-similarity'

/** Accepts the application's and the migration scripts' transactions alike. */
type SqlExecutor = { execute(query: SQL): PromiseLike<readonly Record<string, unknown>[]> }

/**
 * Serialises writers of the same normalized name for the rest of the transaction, then returns
 * the id of the theme that already holds the name, or `null` when it is free.
 */
export async function lockThemeName(
  executor: SqlExecutor,
  normalizedName: string,
): Promise<string | null> {
  await executor.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`theme:${normalizedName}`}, 0))`,
  )
  const [holder] = await executor.execute(
    sql`select ${contentThemes.id} as id from ${contentThemes} where ${contentThemes.normalizedName} = ${normalizedName} limit 1`,
  )
  return typeof holder?.id === 'string' ? holder.id : null
}
