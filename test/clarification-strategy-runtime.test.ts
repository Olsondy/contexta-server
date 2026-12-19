import { describe, expect, it } from 'vitest'
import { clarificationStrategyVersionBodySchema } from '@/modules/content/generation/agent-configuration-contracts'
import {
  evaluateClarificationStrategy,
  parseConfiguredFactAnswer,
  scopedFacts,
  stepAfterPurposeList,
} from '@/modules/content/generation/clarification-strategy-runtime'
import { createDefaultContentClarificationStrategy } from '@/modules/content/generation/default-content-agent'

const word = (entityId: string, lemma: string) => ({
  entityType: 'content_word' as const,
  entityId,
  displayValue: lemma,
  normalizedValue: lemma,
})

const ielts = '雅思词汇训练'
const daily = '日常英语'

const schemeFacts = {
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
} as const

const purposeFacts = {
  learningGoal: '在原创语境中理解并应用目标词。',
  purposeGuidance: '面向学术阅读常见话题，语言以 B2 为主，原创内容。',
  wordbookName: '雅思语境训练',
  wordbookTitleEn: 'IELTS Context Practice',
  difficulty: 'B2',
  learningScenes: ['学术讨论', '写作'],
} as const

/** One confirmed purpose with its own Facts merged over the shared profile. */
function singlePurpose(extra: Record<string, unknown>) {
  return {
    ...schemeFacts,
    learningPurposes: [ielts],
    purposes: { [ielts]: { ...purposeFacts, ...extra } },
  }
}

describe('clarification strategy runtime', () => {
  it('accepts the registered default strategy', () => {
    expect(
      clarificationStrategyVersionBodySchema.parse(createDefaultContentClarificationStrategy())
        .schemaVersion,
    ).toBe('agent-clarification-strategy.v1')
  })

  it('keeps unregistered lemmas in the confirmed word list and dedupes by normalized form', () => {
    const result = evaluateClarificationStrategy(
      createDefaultContentClarificationStrategy(),
      singlePurpose({
        targetWords: [
          word('11111111-1111-4111-8111-111111111111', 'abandon'),
          {
            entityType: 'content_word',
            displayValue: 'corroborate',
            normalizedValue: 'corroborate',
          },
          {
            entityType: 'content_word',
            displayValue: 'corroborate',
            normalizedValue: 'corroborate',
          },
        ],
      }),
    )

    expect(result.complete).toBe(true)
    expect(scopedFacts(result.normalizedFacts, ielts).targetWords).toEqual([
      word('11111111-1111-4111-8111-111111111111', 'abandon'),
      { entityType: 'content_word', displayValue: 'corroborate', normalizedValue: 'corroborate' },
    ])
  })

  it('uses explicit words as a complete target without asking for a count', () => {
    const result = evaluateClarificationStrategy(
      createDefaultContentClarificationStrategy(),
      singlePurpose({
        targetWords: [
          word('11111111-1111-4111-8111-111111111111', 'abandon'),
          word('22222222-2222-4222-8222-222222222222', 'acquire'),
          word('22222222-2222-4222-8222-222222222222', 'acquire'),
          word('33333333-3333-4333-8333-333333333333', 'retain'),
        ],
      }),
    )

    expect(result.complete).toBe(true)
    expect(result.selectedAlternatives[`targetScope@${ielts}`]).toBe('explicitWords')
    expect(result.missingFactIds).not.toContain('requestedWordCount')
    expect(scopedFacts(result.normalizedFacts, ielts).targetWords).toHaveLength(3)
  })

  it('asks for the purpose list first, then each purpose requirements as one question group', () => {
    const strategy = createDefaultContentClarificationStrategy()
    const withoutPurpose = evaluateClarificationStrategy(strategy, {})
    const withPurposes = evaluateClarificationStrategy(strategy, {
      learningPurposes: [ielts, daily],
    })
    const learningGoal = strategy.factDefinitions.find((fact) => fact.factId === 'learningGoal')

    expect(withoutPurpose.nextStep).toEqual({
      kind: 'facts',
      scopeKey: '',
      factIds: ['learningPurposes'],
    })
    expect(withPurposes.purposes.map((purpose) => purpose.name)).toEqual([ielts, daily])
    expect(withPurposes.nextStep).toMatchObject({
      kind: 'facts',
      scopeKey: ielts,
      purposeName: ielts,
    })
    // The whole purpose-requirements group is asked on one card, guidance before the goal.
    const factIds = withPurposes.nextStep?.kind === 'facts' ? withPurposes.nextStep.factIds : []
    expect(factIds).toEqual(
      expect.arrayContaining(['purposeGuidance', 'learningGoal', 'difficulty', 'learningScenes']),
    )
    expect(factIds.indexOf('purposeGuidance')).toBeLessThan(factIds.indexOf('learningGoal'))
    expect(learningGoal?.consumers).toEqual(['content.goal'])
    expect(learningGoal?.scope).toBe('purpose')
  })

  it('keeps the words, difficulty and contexts of each purpose independent', () => {
    const result = evaluateClarificationStrategy(createDefaultContentClarificationStrategy(), {
      ...schemeFacts,
      learningPurposes: [ielts, daily],
      purposes: {
        [ielts]: {
          ...purposeFacts,
          targetWords: [word('11111111-1111-4111-8111-111111111111', 'abandon')],
        },
        [daily]: {
          ...purposeFacts,
          wordbookName: '日常英语',
          wordbookTitleEn: 'Everyday English',
          difficulty: 'B1',
          learningScenes: ['购物'],
          targetWords: [
            word('11111111-1111-4111-8111-111111111111', 'abandon'),
            word('22222222-2222-4222-8222-222222222222', 'acquire'),
          ],
        },
      },
    })

    expect(result.complete).toBe(true)
    expect(scopedFacts(result.normalizedFacts, ielts).difficulty).toBe('B2')
    expect(scopedFacts(result.normalizedFacts, daily).difficulty).toBe('B1')
    expect(scopedFacts(result.normalizedFacts, daily).targetWords).toHaveLength(2)
  })

  it('asks the remaining purpose before completing even when the first is ready', () => {
    const result = evaluateClarificationStrategy(createDefaultContentClarificationStrategy(), {
      ...schemeFacts,
      learningPurposes: [ielts, daily],
      purposes: {
        [ielts]: {
          ...purposeFacts,
          targetWords: [word('11111111-1111-4111-8111-111111111111', 'abandon')],
        },
      },
    })

    expect(result.complete).toBe(false)
    expect(result.nextStep).toMatchObject({ scopeKey: daily, purposeName: daily })
    expect(result.missingFacts.every((fact) => fact.scopeKey === daily)).toBe(true)
  })

  it('ignores Facts of a purpose that is no longer in the purpose list', () => {
    const result = evaluateClarificationStrategy(createDefaultContentClarificationStrategy(), {
      ...singlePurpose({ targetWords: [word('11111111-1111-4111-8111-111111111111', 'abandon')] }),
      purposes: {
        [ielts]: {
          ...purposeFacts,
          targetWords: [word('11111111-1111-4111-8111-111111111111', 'abandon')],
        },
        [daily]: { ...purposeFacts },
      },
    })

    expect(result.purposes.map((purpose) => purpose.name)).toEqual([ielts])
    expect(result.complete).toBe(true)
    expect(scopedFacts(result.normalizedFacts, daily)).toEqual({})
  })

  it('requires selection criteria only when the count-based target branch is selected', () => {
    const result = evaluateClarificationStrategy(
      createDefaultContentClarificationStrategy(),
      singlePurpose({ requestedWordCount: 100 }),
    )

    expect(result.complete).toBe(false)
    expect(result.selectedAlternatives[`targetScope@${ielts}`]).toBe('selectByCriteria')
    expect(result.missingFactIds).toEqual(['selectionCriteria'])
    expect(result.missingFactIds).not.toContain('targetWords')
  })

  it('reports conflicting target branches instead of guessing which one wins', () => {
    const result = evaluateClarificationStrategy(
      createDefaultContentClarificationStrategy(),
      singlePurpose({
        targetWords: [word('11111111-1111-4111-8111-111111111111', 'abandon')],
        requestedWordCount: 100,
        selectionCriteria: '雅思写作高频词',
      }),
    )

    expect(result.complete).toBe(false)
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: 'ALTERNATIVE_CONFLICT',
        groupId: 'targetScope',
        message: '指定单词与单词数量、选词方向只能二选一',
      }),
    )
  })

  it('words the unresolved target follow-up from the Facts names the operator configured', () => {
    const strategy = createDefaultContentClarificationStrategy()
    const facts = singlePurpose({})
    const asked = evaluateClarificationStrategy(strategy, facts)

    expect(asked.issues).toContainEqual(
      expect.objectContaining({
        code: 'UNRESOLVED_ALTERNATIVE',
        groupId: 'targetScope',
        message: '请提供指定单词，或者说明单词数量和选词方向。',
      }),
    )
    expect(asked.issues).not.toContainEqual(
      expect.objectContaining({ code: 'UNRESOLVED_ALTERNATIVE', groupId: 'wordbookDestination' }),
    )

    const renamed = structuredClone(strategy)
    for (const fact of renamed.factDefinitions) {
      if (fact.factId === 'targetWords') fact.displayName = '单词清单'
      if (fact.factId === 'selectionCriteria') fact.displayName = '选词范围'
    }
    expect(evaluateClarificationStrategy(renamed, facts).issues).toContainEqual(
      expect.objectContaining({
        code: 'UNRESOLVED_ALTERNATIVE',
        message: '请提供单词清单，或者说明单词数量和选词范围。',
      }),
    )
  })

  it('asks for a new wordbook by default and skips its name once an existing one is named', () => {
    const strategy = createDefaultContentClarificationStrategy()
    const { wordbookName: _name, wordbookTitleEn: _titleEn, ...withoutWordbook } = purposeFacts
    const target = [word('11111111-1111-4111-8111-111111111111', 'abandon')]
    const unnamed = evaluateClarificationStrategy(strategy, {
      ...schemeFacts,
      learningPurposes: [ielts],
      purposes: { [ielts]: { ...withoutWordbook, targetWords: target } },
    })
    const joined = evaluateClarificationStrategy(strategy, {
      ...schemeFacts,
      learningPurposes: [ielts],
      purposes: {
        [ielts]: {
          ...withoutWordbook,
          targetWords: target,
          targetWordbook: {
            entityType: 'wordbook',
            entityId: '44444444-4444-4444-8444-444444444444',
            displayValue: '雅思核心词',
          },
        },
      },
    })

    // No "new or existing" question: the new-wordbook path is asked as usual.
    expect(unnamed.unresolvedAlternativeGroupIds).toEqual([])
    expect(unnamed.selectedAlternatives[`wordbookDestination@${ielts}`]).toBe('newWordbook')
    expect(unnamed.nextStep).toMatchObject({
      kind: 'facts',
      purposeName: ielts,
      factIds: ['wordbookName', 'wordbookTitleEn'],
    })
    expect(joined.complete).toBe(true)
    expect(joined.selectedAlternatives[`wordbookDestination@${ielts}`]).toBe('existingWordbook')
    expect(joined.missingFactIds).toEqual([])
  })

  it('reports a named wordbook alongside a new wordbook name as conflicting', () => {
    const result = evaluateClarificationStrategy(
      createDefaultContentClarificationStrategy(),
      singlePurpose({
        targetWords: [word('11111111-1111-4111-8111-111111111111', 'abandon')],
        targetWordbook: {
          entityType: 'wordbook',
          entityId: '44444444-4444-4444-8444-444444444444',
          displayValue: '雅思核心词',
        },
      }),
    )

    expect(result.complete).toBe(false)
    expect(result.issues).toContainEqual(
      expect.objectContaining({ code: 'ALTERNATIVE_CONFLICT', groupId: 'wordbookDestination' }),
    )
  })

  it('validates an allocation against the confirmed dynamic question total', () => {
    const result = evaluateClarificationStrategy(createDefaultContentClarificationStrategy(), {
      ...singlePurpose({ targetWords: [word('11111111-1111-4111-8111-111111111111', 'abandon')] }),
      questionsPerWord: 12,
      questionDistribution: {
        readingSingleChoice: 4,
        vocabularySingleChoice: 4,
        readingTrueFalse: 1,
        vocabularyTrueFalse: 1,
      },
    })

    expect(result.complete).toBe(false)
    expect(result.issues).toContainEqual(
      expect.objectContaining({ code: 'INVALID_FACT_VALUE', factId: 'questionDistribution' }),
    )
  })

  it('declares requirement groups in the order the assistant asks them', () => {
    const strategy = createDefaultContentClarificationStrategy()
    expect(strategy.requirementGroups.map((group) => group.groupId)).toEqual([
      'purposes',
      'purposeRequirements',
      'wordbookDestination',
      'targetScope',
      'trainingFormat',
    ])
    const afterPurposes = stepAfterPurposeList(strategy, {})
    const asked = evaluateClarificationStrategy(strategy, { learningPurposes: [ielts] }).nextStep
    expect(asked).toMatchObject({ kind: 'facts', factIds: afterPurposes })
    expect(stepAfterPurposeList(strategy, { learningPurposes: [ielts] })).toBeNull()
  })

  it('keeps inner punctuation when a list answer has one entry per line', () => {
    const scenes = createDefaultContentClarificationStrategy().factDefinitions.find(
      (fact) => fact.factId === 'learningScenes',
    )
    if (!scenes) throw new Error('learningScenes missing')

    expect(
      parseConfiguredFactAnswer(scenes, '介绍规格、用途与定制选项\n协商折扣，确认起订量\n'),
    ).toEqual(['介绍规格、用途与定制选项', '协商折扣,确认起订量'])
    expect(parseConfiguredFactAnswer(scenes, '询盘、报价')).toEqual(['询盘', '报价'])
  })
})
