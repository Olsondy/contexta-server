/**
 * Cross-revision repetition inside one purpose/theme scope. Each word is generated on its own, so
 * a single revision can grade A while the whole book retells one story; these signals only show up
 * when the scope's readings are compared with each other.
 */

export type RepetitionInput = {
  readingParagraphs: readonly string[]
  questionContexts: readonly string[]
}

export type RepetitionSignal = {
  revisions: number
  /** Share of readings whose opening words also open another reading in the scope. */
  readingOpeningRepeatRate: number
  /** Share of question contexts whose opening words also open another context in the scope. */
  questionOpeningRepeatRate: number
  /** Capitalized mid-sentence words found in the most readings, such as recurring character names. */
  topProperNouns: Array<{ word: string; share: number }>
  needsReview: boolean
}

const READING_OPENING_WORDS = 5
const QUESTION_OPENING_WORDS = 4
const OPENING_REPEAT_LIMIT = 0.2
const PROPER_NOUN_LIMIT = 0.25
const MIN_REVISIONS = 4
/**
 * Stopping a batch tolerates more name reuse than flagging it for review: the creation card draws
 * names from a small pool, so two readings sharing a name in a sample of eight is chance.
 */
const STOP_PROPER_NOUN_LIMIT = 0.4

function openingOf(text: string, words: number): string | null {
  const tokens = text
    .toLocaleLowerCase('en')
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .split(/\s+/u)
    .filter(Boolean)
  return tokens.length >= words ? tokens.slice(0, words).join(' ') : null
}

function repeatRate(texts: readonly string[], words: number): number {
  const openings = texts.flatMap((text) => {
    const opening = openingOf(text, words)
    return opening ? [opening] : []
  })
  if (openings.length === 0) return 0
  const counts = new Map<string, number>()
  for (const opening of openings) counts.set(opening, (counts.get(opening) ?? 0) + 1)
  return openings.filter((opening) => (counts.get(opening) ?? 0) > 1).length / openings.length
}

/** Calendar words are capitalized by rule, not because a story reuses them. */
const CALENDAR_WORDS = new Set([
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
])

/** A letter's salutation, such as "Dear Sales Team,", capitalizes a role rather than a name. */
const SALUTATION = /^\s*(?:Dear|Hi|Hello)\b[^,\n]*,/u

/** Capitalized words that do not open a sentence or a quotation, such as recurring names. */
function properNounsOf(paragraphs: readonly string[]): Set<string> {
  const found = new Set<string>()
  for (const paragraph of paragraphs) {
    for (const match of paragraph
      .replace(SALUTATION, '')
      .matchAll(/(?<![.!?:;"“”‘’(]\s*)(?<!^\s*)\b([A-Z][a-z]{2,})\b/gu)) {
      const word = match[1]
      if (word && !CALENDAR_WORDS.has(word)) found.add(word)
    }
  }
  return found
}

export function inspectRepetition(inputs: readonly RepetitionInput[]): RepetitionSignal | null {
  if (inputs.length < MIN_REVISIONS) return null
  const readingOpenings = inputs.flatMap((input) =>
    input.readingParagraphs[0] ? [input.readingParagraphs[0]] : [],
  )
  const questionContexts = inputs.flatMap((input) => input.questionContexts)
  const nounCounts = new Map<string, number>()
  for (const input of inputs) {
    for (const word of properNounsOf(input.readingParagraphs)) {
      nounCounts.set(word, (nounCounts.get(word) ?? 0) + 1)
    }
  }
  const topProperNouns = [...nounCounts.entries()]
    .sort(
      ([leftWord, left], [rightWord, right]) => right - left || leftWord.localeCompare(rightWord),
    )
    .slice(0, 3)
    .map(([word, count]) => ({ word, share: count / inputs.length }))
  const readingOpeningRepeatRate = repeatRate(readingOpenings, READING_OPENING_WORDS)
  const questionOpeningRepeatRate = repeatRate(questionContexts, QUESTION_OPENING_WORDS)
  return {
    revisions: inputs.length,
    readingOpeningRepeatRate,
    questionOpeningRepeatRate,
    topProperNouns,
    needsReview:
      readingOpeningRepeatRate >= OPENING_REPEAT_LIMIT ||
      questionOpeningRepeatRate >= OPENING_REPEAT_LIMIT ||
      (topProperNouns[0]?.share ?? 0) >= PROPER_NOUN_LIMIT,
  }
}

export type RepetitionStop =
  | { signal: 'reading-openings' | 'question-openings'; value: number }
  | { signal: 'proper-noun'; value: number; word: string }

/** The first signal past its stop threshold (ADR 0110), or null when generation may continue. */
export function repetitionStopOf(signal: RepetitionSignal | null): RepetitionStop | null {
  if (!signal) return null
  if (signal.readingOpeningRepeatRate >= OPENING_REPEAT_LIMIT) {
    return { signal: 'reading-openings', value: signal.readingOpeningRepeatRate }
  }
  if (signal.questionOpeningRepeatRate >= OPENING_REPEAT_LIMIT) {
    return { signal: 'question-openings', value: signal.questionOpeningRepeatRate }
  }
  const noun = signal.topProperNouns[0]
  if (noun && noun.share >= STOP_PROPER_NOUN_LIMIT) {
    return { signal: 'proper-noun', value: noun.share, word: noun.word }
  }
  return null
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * Reading paragraphs and question contexts of a revision's content modules, read leniently:
 * unknown shapes simply contribute nothing.
 */
export function repetitionInputOf(modules: readonly unknown[]): RepetitionInput {
  const payloadOf = (type: string) =>
    recordOf(modules.map(recordOf).find((module) => module?.moduleType === type)?.payload)
  const readingParagraphs = arrayOf(payloadOf('anchor-reading')?.paragraphs).flatMap(
    (paragraph) => {
      const text = recordOf(paragraph)?.textEn
      return typeof text === 'string' ? [text] : []
    },
  )
  const questionContexts = arrayOf(payloadOf('practice-set')?.questions).flatMap((question) => {
    const text = recordOf(recordOf(recordOf(question)?.context)?.text)?.en
    return typeof text === 'string' ? [text] : []
  })
  return { readingParagraphs, questionContexts }
}
