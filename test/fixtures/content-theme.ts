import { randomUUID } from 'node:crypto'
import type { Sql } from 'postgres'

/** Explicit immutable ownership for raw SQL fixtures; no runtime defaults or historical mapping. */
export async function createTestContentTheme(
  sql: Sql,
  adminId: string,
  name: string = randomUUID(),
) {
  const themeId = randomUUID()
  const scopeId = randomUUID()
  await sql`insert into content_themes (id,name,normalized_name,created_by_admin_user_id)
    values (${themeId},${name},${name.toLowerCase()},${adminId})`
  await sql`insert into content_theme_scope_revisions(id,theme_id,revision_number,scenes,created_by_admin_user_id)
    values (${scopeId},${themeId},1,'["测试语境"]',${adminId})`
  return { themeId, scopeId }
}
