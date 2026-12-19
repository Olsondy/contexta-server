import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalizeLemma } from '@/modules/content/word-rules'
import {
  type LearningPriorityLevel,
  type PrioritySuggestion,
  suggestionFromWordlistEntry,
  type WordlistEntry,
} from './domain'

/**
 * Reads the unmodified NGSL 1.2 and NAWL 1.2 files in `resources/wordlists/` (ADR 0096 §3). The
 * standalone build traces them through `outputFileTracingIncludes`.
 */
const directory = join(process.cwd(), 'resources', 'wordlists')

/** `Lemma,SFI Rank,SFI,Adjusted Frequency per Million (U)`. */
export function parseNgslStats(text: string): Map<string, number> {
  const ranks = new Map<string, number>()
  for (const line of text.split(/\r?\n/).slice(1)) {
    const [lemma, rank] = line.split(',')
    const value = Number(rank)
    if (lemma?.trim() && Number.isInteger(value)) ranks.set(normalizeLemma(lemma), value)
  }
  return ranks
}

/** A corpus paragraph and references, then one lowercase headword per line. */
export function parseNawlHeadwords(text: string): Set<string> {
  return new Set(
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^[a-z][a-z'-]*$/.test(line)),
  )
}

type WordlistIndex = {
  entries: Map<string, WordlistEntry>
  /** `{ lemma: level }`, sent to PostgreSQL as one JSONB parameter for list filters. */
  levelsJson: string
}

let index: WordlistIndex | null = null

function loadIndex(): WordlistIndex {
  if (index) return index
  const ngsl = parseNgslStats(readFileSync(join(directory, 'ngsl-1.2-stats.csv'), 'utf8'))
  const nawl = parseNawlHeadwords(
    readFileSync(join(directory, 'nawl-1.2-alphabetized.txt'), 'utf8'),
  )
  const entries = new Map<string, WordlistEntry>()
  for (const [lemma, rank] of ngsl) entries.set(lemma, { list: 'NGSL 1.2', rank })
  for (const lemma of nawl)
    if (!entries.has(lemma)) entries.set(lemma, { list: 'NAWL 1.2', rank: null })
  const levels: Record<string, LearningPriorityLevel> = {}
  for (const [lemma, entry] of entries) {
    const suggestion = suggestionFromWordlistEntry(entry)
    if (suggestion) levels[lemma] = suggestion.level
  }
  index = { entries, levelsJson: JSON.stringify(levels) }
  return index
}

/** The suggestion for one Word; exact headword match only, since inflected forms mismatch. */
export function wordlistSuggestion(lemma: string): PrioritySuggestion | null {
  return suggestionFromWordlistEntry(loadIndex().entries.get(normalizeLemma(lemma)) ?? null)
}

export function wordlistSuggestionLevelsJson(): string {
  return loadIndex().levelsJson
}
