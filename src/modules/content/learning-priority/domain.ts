import { z } from 'zod'
import { isCalendarDate } from '@/lib/business-calendar'

/** ADR 0096: an operator's high/medium/low call for one Word in one purpose and exact theme. */
export const learningPriorityLevels = ['high', 'medium', 'low'] as const
export type LearningPriorityLevel = (typeof learningPriorityLevels)[number]

export const learningPriorityLevelLabels: Record<LearningPriorityLevel, string> = {
  high: '高',
  medium: '中',
  low: '低',
}

/** `wordlist_reference` means the operator adopted the deterministic word-list reference level. */
export type LearningPriorityBasis = 'editorial' | 'wordlist_reference'

export type LearningPriorityReference = {
  ruleVersion: string
  list: string
  rank: number | null
}

/** ADR 0096 §3: the published word lists the reference level reads. */
export type WordlistName = 'NGSL 1.2' | 'NAWL 1.2'
/** One local lemma's place in the word lists; NAWL publishes no downloadable rank. */
export type WordlistEntry = { list: 'NGSL 1.2'; rank: number } | { list: 'NAWL 1.2'; rank: null }

/**
 * Bands confirmed by the operator on 2026-11-17 after the coverage report: NAWL and NGSL beyond
 * the first 1,000 are high, the NGSL top 1,000 is medium, and Words in neither list get no
 * suggestion. Changing the bands needs a new version so adopted references stay explainable.
 */
export const WORDLIST_REFERENCE_RULE_VERSION = 'wordlist-reference.v1'
const NGSL_MEDIUM_MAX_RANK = 1000

/** The word-list reference level, shown as “建议” and written only when an operator adopts it. */
export type PrioritySuggestion = {
  level: LearningPriorityLevel
  reference: LearningPriorityReference
  /** e.g. “NGSL 第 312 位” or “NAWL 收录”. */
  basisLabel: string
}

export function suggestionFromWordlistEntry(
  entry: WordlistEntry | null,
): PrioritySuggestion | null {
  if (!entry) return null
  const reference = {
    ruleVersion: WORDLIST_REFERENCE_RULE_VERSION,
    list: entry.list,
    rank: entry.rank,
  }
  if (entry.list === 'NAWL 1.2') return { level: 'high', reference, basisLabel: 'NAWL 收录' }
  return {
    level: entry.rank > NGSL_MEDIUM_MAX_RANK ? 'high' : 'medium',
    reference,
    basisLabel: `NGSL 第 ${entry.rank} 位`,
  }
}

/** The reason recorded when a suggestion is adopted. */
export function suggestionReason(suggestion: PrioritySuggestion): string {
  return `依据词表：${suggestion.basisLabel}`
}

export const MAX_PRIORITY_REASON_LENGTH = 200
export const MAX_PRIORITY_BULK_WORDS = 100

/** Filters for one exact scope; `unset` means the Word is a member there without a value. */
export const singleScopePriorityFilters = [
  'all',
  'high',
  'medium',
  'low',
  'unset',
  'differs',
] as const
/** Filters when the range spans several scopes (all purposes, or one purpose with all themes). */
export const multiScopePriorityFilters = ['all', 'has-unset', 'has-differs', 'complete'] as const
export type PriorityFilter =
  | (typeof singleScopePriorityFilters)[number]
  | (typeof multiScopePriorityFilters)[number]

/** Purpose and theme narrowing; a theme is only meaningful together with its purpose. */
export type PriorityRange = { purposeId: string | null; themeId: string | null }

export const priorityLevelInputSchema = z
  .union([z.enum(learningPriorityLevels), z.literal('none')])
  .transform((value) => (value === 'none' ? null : value))

const reasonSchema = z
  .string()
  .trim()
  .max(MAX_PRIORITY_REASON_LENGTH, `判断理由不能超过 ${MAX_PRIORITY_REASON_LENGTH} 个字符`)

function requireReason(
  value: { level: LearningPriorityLevel | null; reasonZh: string },
  ctx: z.RefinementCtx,
) {
  if (value.level && !value.reasonZh) {
    ctx.addIssue({ code: 'custom', path: ['reasonZh'], message: '请填写判断理由' })
  }
}

export const setWordPriorityInputSchema = z
  .strictObject({
    wordId: z.uuid(),
    purposeId: z.uuid(),
    themeId: z.uuid(),
    level: priorityLevelInputSchema,
    reasonZh: reasonSchema.default(''),
  })
  .superRefine(requireReason)

export const setWordsPriorityInputSchema = z
  .strictObject({
    wordIds: z
      .array(z.uuid().transform((id) => id.toLowerCase()))
      .min(1, '请选择词条')
      .max(MAX_PRIORITY_BULK_WORDS, `每次最多设置 ${MAX_PRIORITY_BULK_WORDS} 个词条`)
      .transform((ids) => [...new Set(ids)].sort()),
    purposeId: z.uuid(),
    themeId: z.uuid(),
    level: priorityLevelInputSchema,
    reasonZh: reasonSchema.default(''),
  })
  .superRefine(requireReason)

const archivedFilterSchema = z.enum(['active', 'archived', 'all'])
const calendarDateSchema = z.string().refine(isCalendarDate, '登记时间无效，请刷新页面')
const priorityFilterSchema = z.enum([
  ...new Set([...singleScopePriorityFilters, ...multiScopePriorityFilters]),
] as [PriorityFilter, ...PriorityFilter[]])

/**
 * Adopting suggestions (ADR 0096 §4): the chosen Words in one exact scope (dialog, Sheet row and
 * bulk selection), every unset scope of one Word (Sheet footer), or every unset Word × scope pair
 * of the registry's current filter result across all pages.
 */
export const adoptSuggestionsInputSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('scope-words'),
    wordIds: z
      .array(z.uuid().transform((id) => id.toLowerCase()))
      .min(1, '请选择词条')
      .max(MAX_PRIORITY_BULK_WORDS, `每次最多处理 ${MAX_PRIORITY_BULK_WORDS} 个词条`)
      .transform((ids) => [...new Set(ids)].sort()),
    purposeId: z.uuid(),
    themeId: z.uuid(),
  }),
  z.strictObject({ mode: z.literal('word-unset'), wordId: z.uuid() }),
  z.strictObject({
    mode: z.literal('range-unset'),
    query: z.string().max(200).default(''),
    archived: archivedFilterSchema.default('active'),
    purposeId: z.uuid().nullable().default(null),
    themeId: z.uuid().nullable().default(null),
    priority: priorityFilterSchema.default('all'),
    createdFrom: calendarDateSchema.nullable().default(null),
    createdTo: calendarDateSchema.nullable().default(null),
  }),
])
export type AdoptSuggestionsInput = z.input<typeof adoptSuggestionsInputSchema>

export type SetWordPriorityInput = z.input<typeof setWordPriorityInputSchema>
export type SetWordsPriorityInput = z.input<typeof setWordsPriorityInputSchema>
