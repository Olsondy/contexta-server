import type { WordbookArchivedFilter } from '@/modules/content/generation/wordbook-service'
import { learningPurposeCodeSchema } from './learning-purpose'

export type WordbookListParams = {
  query: string
  purpose?: string
  archived: WordbookArchivedFilter
  /** Free or paid wordbooks only (ADR 0104); absent shows both. */
  access?: 'free' | 'paid'
}

export function parseWordbookListSearchParams(
  raw: Record<string, string | string[] | undefined>,
): WordbookListParams {
  const query = typeof raw.q === 'string' ? raw.q : ''
  const purpose = typeof raw.purpose === 'string' ? raw.purpose : undefined
  const archived = typeof raw.archived === 'string' ? raw.archived : undefined
  const access = raw.access === 'free' || raw.access === 'paid' ? raw.access : undefined
  return {
    query,
    purpose: purpose && learningPurposeCodeSchema.safeParse(purpose).success ? purpose : undefined,
    archived: (['active', 'archived', 'all'].includes(archived ?? '')
      ? archived
      : 'active') as WordbookArchivedFilter,
    access,
  }
}
