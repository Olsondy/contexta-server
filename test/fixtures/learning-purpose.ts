import type { Sql } from 'postgres'
import { resolveLearningPurpose } from '@/modules/content/generation/learning-purpose-resolver'

/** Registers (or reuses) a learning purpose for raw-SQL integration fixtures. */
export async function ensureTestLearningPurpose(sql: Sql, name = '托福') {
  const purpose = resolveLearningPurpose(name)
  const [row] = await sql<Array<{ id: string; code: string }>>`
    insert into learning_purposes (code, name, normalized_name)
    values (${purpose.code}, ${purpose.name}, ${purpose.normalizedName})
    on conflict (normalized_name) do update set name = learning_purposes.name
    returning id, code
  `
  if (!row) throw new Error('Failed to register test learning purpose')
  return row
}
