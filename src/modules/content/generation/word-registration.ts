import { inArray, sql } from 'drizzle-orm'
import { words } from '@/db/schema'
import { appendAuditLog, type DbTransaction } from '@/modules/audit/service'
import { type ContentActor, ContentServiceError } from '@/modules/content/service'
import { MAX_LEMMA_LENGTH, normalizeLemma } from '@/modules/content/word-rules'
import type { ResolvedEntityReference, WordReference } from './agent-configuration-contracts'

/** Word-list provenance is audit evidence, independent of content ownership. */
export type SelectionProvenance =
  | { kind: 'agent_recommendation' }
  | { kind: 'operator_list' }
  | { kind: 'third_party_list'; listSource: string }

/** Compares source names regardless of case, width, spacing and punctuation. */
export function normalizeSourceName(value: string): string {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase('en-US')
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}

/**
 * The one active source a stated list origin names, if any: an exact name match first, otherwise
 * the only source whose name contains, or is contained in, the stated origin.
 */
export function matchStatedSource<T extends { name: string }>(
  listSource: string,
  sources: readonly T[],
): T | null {
  const stated = normalizeSourceName(listSource)
  if (!stated) return null
  const named = sources.map((source) => ({ source, key: normalizeSourceName(source.name) }))
  const exact = named.filter(({ key }) => key === stated)
  if (exact.length === 1) return exact[0]?.source ?? null
  if (exact.length > 1) return null
  const partial = named.filter(({ key }) => key && (key.includes(stated) || stated.includes(key)))
  return partial.length === 1 ? (partial[0]?.source ?? null) : null
}

/** Register only missing global Words inside approval; content provenance belongs to themes. */
export async function registerSchemeWords(
  input: {
    references: readonly WordReference[]
    schemeTitle: string
    purposeName: string
    approvalId: string
    provenance: SelectionProvenance
  },
  actor: ContentActor,
  tx: DbTransaction,
): Promise<{ words: ResolvedEntityReference[]; newWordIds: string[] }> {
  const lemmas = new Map<string, string>()
  for (const reference of input.references) {
    const lemma = reference.displayValue.trim()
    const normalized = normalizeLemma(lemma)
    if (!normalized || lemma.length > MAX_LEMMA_LENGTH) {
      throw new ContentServiceError(
        `单词“${lemma}”不符合词形要求（1–${MAX_LEMMA_LENGTH} 个字符）`,
        'VALIDATION_FAILED',
      )
    }
    if (!lemmas.has(normalized)) lemmas.set(normalized, lemma)
  }
  // Serialize concurrent approvals that register the same lemma.
  for (const normalized of [...lemmas.keys()].sort()) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`word-lemma:${normalized}`}, 0))`,
    )
  }
  const existing = await tx
    .select({
      id: words.id,
      lemma: words.lemma,
      normalizedLemma: words.normalizedLemma,
      archivedAt: words.archivedAt,
    })
    .from(words)
    .where(inArray(words.normalizedLemma, [...lemmas.keys()]))
  const archived = existing.filter((word) => word.archivedAt)
  if (archived.length > 0) {
    throw new ContentServiceError(
      `词条 ${archived.map((word) => word.lemma).join('、')} 已归档，请先恢复或从词表移除后再确认`,
      'CONFLICT',
      { archivedLemmas: archived.map((word) => word.lemma) },
    )
  }
  const byNormalized = new Map(existing.map((word) => [word.normalizedLemma, word]))
  const missing = [...lemmas].filter(([normalized]) => !byNormalized.has(normalized))
  const newWordIds: string[] = []
  if (missing.length > 0) {
    const registrationMethod: 'manual' | 'agent' =
      input.provenance.kind === 'agent_recommendation' ? 'agent' : 'manual'
    const inserted = await tx
      .insert(words)
      .values(
        missing.map(([normalizedLemma, lemma]) => ({
          lemma,
          normalizedLemma,
          registrationMethod,
          createdByAdminUserId: actor.adminUserId,
        })),
      )
      .returning({ id: words.id, lemma: words.lemma, normalizedLemma: words.normalizedLemma })
    for (const word of inserted) {
      byNormalized.set(word.normalizedLemma, { ...word, archivedAt: null })
      newWordIds.push(word.id)
    }
    await appendAuditLog(
      actor,
      {
        action: 'words.registered_from_scheme',
        targetType: 'scheme_approval',
        targetId: input.approvalId,
        metadata: {
          approvalId: input.approvalId,
          schemeTitle: input.schemeTitle,
          purposeName: input.purposeName,
          provenance: input.provenance.kind,
          ...(input.provenance.kind === 'third_party_list'
            ? { listSource: input.provenance.listSource }
            : {}),
          wordIds: newWordIds,
        },
      },
      tx,
    )
  }
  return {
    words: [...lemmas.keys()].map((normalized) => {
      const word = byNormalized.get(normalized)
      if (!word) throw new ContentServiceError('词条登记结果不完整', 'INVALID_STATE')
      return {
        entityType: 'content_word' as const,
        entityId: word.id,
        displayValue: word.lemma,
        normalizedValue: word.normalizedLemma,
      }
    }),
    newWordIds,
  }
}
