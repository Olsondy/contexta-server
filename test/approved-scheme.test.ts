import { describe, expect, it } from 'vitest'
import { agentConfigurationRef } from '@/modules/content/generation/agent-configuration-resolver'
import {
  type ApprovedSchemeCompilerInput,
  approvedGenerationSchemeSchema,
  compileApprovedGenerationScheme,
} from '@/modules/content/generation/approved-scheme'
import { approvedSchemeProposalBodySchema } from '@/modules/content/generation/approved-scheme-contracts'
import { resolveLearningPurpose } from '@/modules/content/generation/learning-purpose-resolver'
import {
  LEGACY_RULE_2,
  LEGACY_SOURCES_LINE,
  SOURCE_FREE_RULE_2,
} from '@/modules/content/generation/source-free-prompt'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import { defaultResolvedAgentConfiguration } from './fixtures/agent-configuration'
import { testConfirmedFacts, testPurposeFacts, testWordReference } from './fixtures/scheme-facts'

const ids = {
  scheme: '55555555-5555-4555-8555-555555555555',
  conversation: '66666666-6666-4666-8666-666666666666',
  proposal: '77777777-7777-4777-8777-777777777777',
  approval: '88888888-8888-4888-8888-888888888888',
  word: '99999999-9999-4999-8999-999999999999',
}

const promptArtifacts = [
  {
    stage: 'content',
    taskPromptVersionId: 'content-task.v1',
    taskPromptTemplate: '根据冻结的 Scheme 和结构化输入一次生成完整内容。',
    taskPromptHash: stableGenerationHash('根据冻结的 Scheme 和结构化输入一次生成完整内容。'),
  },
]

function compilerInput(): ApprovedSchemeCompilerInput {
  const { configuration, configurationHash } = defaultResolvedAgentConfiguration()
  return {
    schemeId: ids.scheme,
    title: '雅思语境词汇训练',
    conversationId: ids.conversation,
    proposalId: ids.proposal,
    approvalId: ids.approval,
    approvedAt: '2026-08-31T08:00:00.000Z',
    approvedByAdminUserId: 'admin-user',
    agentConfiguration: configuration,
    agentConfigurationHash: configurationHash,
    recipeKey: 'vocabulary-training.v1',
    confirmedFacts: testConfirmedFacts(
      [
        {
          name: '雅思词汇训练',
          facts: testPurposeFacts('雅思', {
            targetWords: [testWordReference(ids.word, 'abandon')],
          }),
        },
      ],
      { optionalModules: ['morphology.v1'] },
    ),
    contentStandardRef: 'short-training.v2',
    workflowRef: 'short-training-workflow.v2',
    promptArtifacts,
    outputContract: {
      schemaVersion: 'content-package.v2',
      moduleVersions: ['lexical.v1', 'practice-set.v1', 'deep-analysis.v1'],
    },
    validationPolicy: {
      rulesVersion: 'generation-scheme-rules.v5',
      requiredChecks: ['schema', 'question-allocation', 'original-content'],
    },
    evaluationPolicy: { suiteVersion: 'content-scheme-evaluation.v2', minimumPassRate: 1 },
    executionPolicy: {
      maxRepairAttemptsPerStage: 1,
      maxCalls: 2,
      maxTotalTokens: 50_000,
    },
  }
}

describe('approved generation scheme compiler', () => {
  it('never stores the removed source line, even from a proposal frozen before ADR 0113', () => {
    const legacyTemplate = `${LEGACY_RULE_2}\n${LEGACY_SOURCES_LINE}\n当前词条：{{word}}`
    const input = compilerInput()
    const scheme = compileApprovedGenerationScheme({
      ...input,
      promptArtifacts: [
        {
          ...promptArtifacts[0],
          stage: 'content',
          taskPromptVersionId: 'content-task.v1',
          taskPromptTemplate: legacyTemplate,
          taskPromptHash: stableGenerationHash(legacyTemplate),
        },
      ],
    })
    const [artifact] = scheme.promptArtifacts
    expect(artifact?.taskPromptTemplate).not.toContain('合法来源')
    expect(artifact?.taskPromptTemplate).toContain(SOURCE_FREE_RULE_2)
    expect(artifact?.taskPromptVersionId).toBe('content-task.v1:source-free')
    expect(artifact?.taskPromptHash).toBe(stableGenerationHash(artifact?.taskPromptTemplate))
  })

  it('compiles confirmed facts into an immutable explicit-word scheme', () => {
    const scheme = compileApprovedGenerationScheme(compilerInput())

    expect(scheme.contentSpec.purposes[0]?.targetScope).toEqual(
      expect.objectContaining({ mode: 'explicit_words', requestedItemCount: 1 }),
    )
    expect(scheme.contentSpec.rules.questionsPerItem).toBe(20)
    expect(Object.values(scheme.contentSpec.rules.questionDistribution)).toEqual([5, 5, 5, 5])
    expect(scheme.contentSpec.enabledOptionalModules).toEqual(['morphology.v1'])
    expect(scheme.contentSpec).not.toHaveProperty('tts')
    expect(scheme.compilation.schemeHash).toMatch(/^[a-f0-9]{64}$/)
    expect(approvedGenerationSchemeSchema.parse(scheme)).toEqual(scheme)
  })

  it('freezes the confirmed learning purpose with its guidance and a server code', () => {
    const scheme = compileApprovedGenerationScheme(compilerInput())

    expect(scheme.contentSpec.purposes).toEqual([
      {
        code: resolveLearningPurpose('雅思词汇训练').code,
        name: '雅思词汇训练',
        guidance: '面向学术阅读常见话题，语言以 B2 为主，原创内容。',
        goal: '在原创语境中理解并应用目标词。',
        difficulty: 'B2',
        scenes: ['学术讨论', '写作'],
        targetScope: expect.objectContaining({ mode: 'explicit_words', requestedItemCount: 1 }),
      },
    ])
  })

  it('compiles several purposes with their own words and profile around shared rules', () => {
    const input = compilerInput()
    input.confirmedFacts = testConfirmedFacts([
      {
        name: '雅思词汇训练',
        facts: testPurposeFacts('雅思', { targetWords: [testWordReference(ids.word, 'abandon')] }),
      },
      {
        name: '日常英语',
        facts: testPurposeFacts('日常', {
          difficulty: 'B1',
          learningScenes: ['购物'],
          requestedWordCount: 30,
          selectionCriteria: '日常高频动词',
        }),
      },
    ])
    const scheme = compileApprovedGenerationScheme(input)

    expect(scheme.contentSpec.purposes.map((purpose) => purpose.name)).toEqual([
      '雅思词汇训练',
      '日常英语',
    ])
    expect(scheme.contentSpec.purposes.map((purpose) => purpose.difficulty)).toEqual(['B2', 'B1'])
    expect(scheme.contentSpec.purposes[1]?.targetScope).toEqual({
      mode: 'select_by_criteria',
      requestedItemCount: 30,
      selectionCriteria: '日常高频动词',
    })
    expect(scheme.contentSpec.rules.questionsPerItem).toBe(20)
  })

  it('refuses a purpose that another purpose confirmed as a content context', () => {
    const input = compilerInput()
    input.confirmedFacts = testConfirmedFacts([
      {
        name: '雅思词汇训练',
        facts: testPurposeFacts('雅思', {
          targetWords: [testWordReference(ids.word, 'abandon')],
          learningScenes: ['日常英语'],
        }),
      },
      {
        name: '日常英语',
        facts: testPurposeFacts('日常', { targetWords: [testWordReference(ids.word, 'abandon')] }),
      },
    ])

    expect(() => compileApprovedGenerationScheme(input)).toThrow(
      '学习用途“日常英语”不能同时作为内容场景“日常英语”',
    )
  })

  it('refuses a learning purpose that is also confirmed as a content context', () => {
    const input = compilerInput()
    input.confirmedFacts = testConfirmedFacts([
      {
        name: 'ielts',
        facts: testPurposeFacts('ielts', {
          targetWords: [testWordReference(ids.word, 'abandon')],
          learningScenes: ['ＩＥＬＴＳ', '校园生活'],
        }),
      },
    ])

    expect(() => compileApprovedGenerationScheme(input)).toThrow(
      '学习用途“ielts”不能同时作为内容场景“IELTS”',
    )
  })

  it('compiles count and criteria into a selection target without inventing words', () => {
    const input = compilerInput()
    input.confirmedFacts = testConfirmedFacts([
      {
        name: '雅思词汇训练',
        facts: testPurposeFacts('雅思', {
          requestedWordCount: 100,
          selectionCriteria: '雅思写作高频抽象词汇',
        }),
      },
    ])
    const scheme = compileApprovedGenerationScheme(input)

    expect(scheme.contentSpec.purposes[0]?.targetScope).toEqual({
      mode: 'select_by_criteria',
      requestedItemCount: 100,
      selectionCriteria: '雅思写作高频抽象词汇',
    })
  })

  it('produces the same Scheme hash for the same approved input', () => {
    const first = compileApprovedGenerationScheme(compilerInput())
    const second = compileApprovedGenerationScheme(compilerInput())

    expect(second.compilation).toEqual(first.compilation)
  })

  it('freezes a compact reference to the Conversation configuration', () => {
    const input = compilerInput()
    const scheme = compileApprovedGenerationScheme(input)

    expect(scheme.provenance.agentConfiguration).toEqual(
      agentConfigurationRef(input.agentConfiguration, input.agentConfigurationHash),
    )
  })

  it('verifies a legacy Conversation snapshot and compiles a scheme without its retired TTS copy', () => {
    const input = compilerInput()
    const recipe = input.agentConfiguration.recipes[0]
    if (!recipe) throw new Error('Expected a recipe')
    recipe.configuration.tts = {
      schemaVersion: 'recipe-tts-capability.v1',
      requiredSlots: [{ slotKey: 'word.pronunciation.uk', language: 'en', accent: 'british' }],
      autoGenerateByDefault: true,
    }
    input.agentConfigurationHash = stableGenerationHash(input.agentConfiguration)
    const scheme = compileApprovedGenerationScheme(input)
    expect(scheme.contentSpec).not.toHaveProperty('tts')
    expect(scheme.provenance.agentConfiguration.configurationHash).toBe(
      input.agentConfigurationHash,
    )
  })

  it('rejects a configuration that does not match the frozen Conversation hash', () => {
    const input = compilerInput()
    input.agentConfigurationHash = stableGenerationHash('another configuration')

    expect(() => compileApprovedGenerationScheme(input)).toThrow(
      'Scheme Compiler 使用的助手配置与 Conversation 冻结 hash 不一致',
    )
  })

  it('rejects a recipe that the frozen configuration does not register', () => {
    const input = { ...compilerInput(), recipeKey: 'sales-script.v1' }

    expect(() => compileApprovedGenerationScheme(input)).toThrow(
      '没有开放内容类型：sales-script.v1',
    )
  })
})

describe('versioned source-free scheme contracts', () => {
  const theme = {
    themeId: ids.scheme,
    themeScopeRevisionId: ids.proposal,
    name: '校园生活',
    scenes: ['校园'],
  }
  const legacyTheme = { ...theme, sourceId: ids.approval, sourceName: 'Agent原创内容' }

  it('parses source-free v2 and historical v1 frozen schemes', () => {
    const v2 = compileApprovedGenerationScheme({
      ...compilerInput(),
      themes: { [resolveLearningPurpose('雅思词汇训练').code]: theme },
    })
    expect(v2.schemaVersion).toBe('approved-generation-scheme.v2')
    expect(approvedGenerationSchemeSchema.parse(v2)).toEqual(v2)
    const v1 = {
      ...v2,
      schemaVersion: 'approved-generation-scheme.v1',
      contentSpec: {
        ...v2.contentSpec,
        purposes: v2.contentSpec.purposes.map((purpose) => ({ ...purpose, theme: legacyTheme })),
      },
    }
    expect(approvedGenerationSchemeSchema.parse(v1).schemaVersion).toBe(
      'approved-generation-scheme.v1',
    )
  })

  it.each(['new', 'existing'] as const)('parses v1 and v2 proposals with %s themes', (mode) => {
    const scheme = compileApprovedGenerationScheme(compilerInput())
    const plan = {
      purposeCode: 'test',
      purposeName: '测试用途',
      purposeIsNew: false,
      suggestedName: '测试词本',
      suggestedTitleEn: 'Test Words',
      reusableWordIds: [],
      wordRegistration: { newLemmas: [], archivedLemmas: [], provenance: 'operator_list' },
    }
    const body = {
      schemaVersion: 'approved-scheme-proposal.v2',
      title: 'Test proposal',
      confirmedFacts: {},
      purposePlans: [
        {
          ...plan,
          theme:
            mode === 'existing'
              ? { ...theme, mode }
              : { mode, name: theme.name, scenes: theme.scenes },
        },
      ],
      contentStandardRef: 'short-training.v2',
      workflowRef: 'short-training-workflow.v2',
      promptArtifacts: scheme.promptArtifacts,
      outputContract: scheme.outputContract,
      validationPolicy: scheme.validationPolicy,
      evaluationPolicy: scheme.evaluationPolicy,
      executionPolicy: scheme.executionPolicy,
    }
    expect(approvedSchemeProposalBodySchema.parse(body).schemaVersion).toBe(
      'approved-scheme-proposal.v2',
    )
    expect(
      approvedSchemeProposalBodySchema.parse({
        ...body,
        schemaVersion: 'approved-scheme-proposal.v1',
        purposePlans: [
          {
            ...plan,
            theme:
              mode === 'existing'
                ? { ...legacyTheme, mode }
                : { mode, name: theme.name, sourceName: 'Agent原创内容', scenes: theme.scenes },
          },
        ],
      }).schemaVersion,
    ).toBe('approved-scheme-proposal.v1')
  })
})
