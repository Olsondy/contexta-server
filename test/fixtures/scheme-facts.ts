import { purposeScopeKey } from '@/modules/content/generation/learning-purpose'

const sharedFacts = {
  questionsPerWord: 20,
  questionDistribution: {
    readingSingleChoice: 5,
    vocabularySingleChoice: 5,
    readingTrueFalse: 5,
    vocabularyTrueFalse: 5,
  },
  readingLength: { min: 250, max: 300 },
  analysisDepth: 'detailed',
  optionalModules: [],
}

export function testWordReference(entityId: string, lemma: string) {
  return {
    entityType: 'content_word' as const,
    entityId,
    displayValue: lemma,
    normalizedValue: lemma,
  }
}

/** Confirmed Facts of one purpose; overrides replace or extend the defaults. */
export function testPurposeFacts(name: string, overrides: Record<string, unknown> = {}) {
  return {
    purposeGuidance: '面向学术阅读常见话题，语言以 B2 为主，原创内容。',
    learningGoal: '在原创语境中理解并应用目标词。',
    // Cover titles are limited to 12 characters (ADR 0101 §5); purpose names carry random suffixes.
    wordbookName: `${Array.from(name).slice(0, 6).join('').trim()}语境训练`,
    wordbookTitleEn: `${name} Context Practice`,
    difficulty: 'B2',
    learningScenes: ['学术讨论', '写作'],
    ...overrides,
  }
}

/**
 * Confirmed Facts in their nested form: shared Facts at the top and each purpose's Facts under
 * `purposes[scopeKey]`.
 */
export function testConfirmedFacts(
  purposes: Array<{ name: string; facts: Record<string, unknown> }>,
  shared: Record<string, unknown> = {},
) {
  return {
    ...sharedFacts,
    ...shared,
    learningPurposes: purposes.map((purpose) => purpose.name),
    purposes: Object.fromEntries(
      purposes.map((purpose) => [purposeScopeKey(purpose.name), purpose.facts]),
    ),
  }
}
