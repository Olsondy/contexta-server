import { describe, expect, it } from 'vitest'
import { compileApprovedGenerationScheme } from '@/modules/content/generation/approved-scheme'
import { approvedGenerationSchemeSchema } from '@/modules/content/generation/approved-scheme-contracts'
import { createDefaultContentPromptOperations } from '@/modules/content/generation/default-content-agent'
import {
  contentGenerationExecutionSnapshotSchema,
  renderContentGenerationExecution,
} from '@/modules/content/generation/execution-prompt-renderer'
import { resolveLearningPurpose } from '@/modules/content/generation/learning-purpose-resolver'
import {
  LEGACY_RULE_2,
  LEGACY_SOURCES_LINE,
  SOURCE_FREE_RULE_2,
} from '@/modules/content/generation/source-free-prompt'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import { defaultResolvedAgentConfiguration } from './fixtures/agent-configuration'
import { testConfirmedFacts, testPurposeFacts, testWordReference } from './fixtures/scheme-facts'

const id = (prefix: string) =>
  `${prefix.repeat(8)}-${prefix.repeat(4)}-4${prefix.repeat(3)}-8${prefix.repeat(3)}-${prefix.repeat(12)}`
const ids = {
  configuration: id('1'),
  profile: id('2'),
  strategy: id('3'),
  capability: id('f'),
  prompt: id('4'),
  scheme: id('5'),
  conversation: id('6'),
  proposal: id('7'),
  approval: id('8'),
  word: id('9'),
  selection: id('a'),
  execution: id('b'),
  source: id('c'),
  provider: id('d'),
  model: id('e'),
}

const ieltsCode = resolveLearningPurpose('雅思').code
const ieltsGuidance = '面向学术阅读常见话题，语言以 B2 为主，原创内容。'

const testTaskPromptTemplate =
  '根据 {{scheme}}、{{word}} 和 {{reviewedContexts}} 为学习用途 {{purpose}} 生成当前阶段内容。'

/**
 * A scheme as persisted before ADR 0113: the compiler now strips the source line, so put the raw
 * template back and re-seal the hash, otherwise the renderer would only ever see clean templates.
 */
function frozenBeforeSourceRemoval(
  scheme: ReturnType<typeof approvedScheme>,
  taskPromptTemplate: string,
  bodyOverrides: Record<string, unknown> = {},
) {
  const { compilation, ...body } = scheme
  const frozenBody = {
    ...body,
    ...bodyOverrides,
    promptArtifacts: body.promptArtifacts.map((artifact) =>
      artifact.stage === 'content'
        ? {
            ...artifact,
            taskPromptVersionId: artifact.taskPromptVersionId.replace(/:source-free$/u, ''),
            taskPromptTemplate,
            taskPromptHash: stableGenerationHash(taskPromptTemplate),
          }
        : artifact,
    ),
  }
  return approvedGenerationSchemeSchema.parse({
    ...frozenBody,
    compilation: { ...compilation, schemeHash: stableGenerationHash(frozenBody) },
  })
}

function approvedScheme(
  purposeName = '雅思',
  taskPromptTemplate = testTaskPromptTemplate,
  extraPurposes: Array<{ name: string; facts: Record<string, unknown> }> = [],
) {
  const { configuration, configurationHash } = defaultResolvedAgentConfiguration()
  return compileApprovedGenerationScheme({
    schemeId: ids.scheme,
    title: '指定词训练',
    conversationId: ids.conversation,
    proposalId: ids.proposal,
    approvalId: ids.approval,
    approvedAt: '2026-08-31T08:00:00.000Z',
    approvedByAdminUserId: 'admin-user',
    agentConfiguration: configuration,
    agentConfigurationHash: configurationHash,
    recipeKey: 'vocabulary-training.v1',
    confirmedFacts: testConfirmedFacts([
      {
        name: purposeName,
        facts: testPurposeFacts(purposeName, {
          purposeGuidance: ieltsGuidance,
          learningScenes: ['写作'],
          targetWords: [testWordReference(ids.word, 'abandon')],
        }),
      },
      ...extraPurposes,
    ]),
    contentStandardRef: 'short-training.v2',
    workflowRef: 'short-training-workflow.v2',
    promptArtifacts: [
      {
        stage: 'content',
        taskPromptVersionId: 'content-stage.v1',
        taskPromptTemplate,
        taskPromptHash: stableGenerationHash(taskPromptTemplate),
        repairPromptVersionId: 'content-repair.v1',
        repairPromptTemplate: '修复 {{candidate}} 中的 {{errors}}。',
        repairPromptHash: stableGenerationHash('修复 {{candidate}} 中的 {{errors}}。'),
      },
    ],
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
  })
}

function executionInput() {
  const reviewedBody = 'An original reviewed context for the target word.'
  return {
    executionId: ids.execution,
    approvedScheme: approvedScheme(),
    purposeCode: ieltsCode,
    selection: {
      snapshotId: ids.selection,
      selectionHash: 'd'.repeat(64),
      wordIds: [ids.word],
    },
    word: {
      wordId: ids.word,
      lemma: 'abandon',
      normalizedLemma: 'abandon',
      selectedSenseHints: [],
      reviewedContexts: [
        {
          contextId: 'context-1',
          type: 'editorial',
          body: reviewedBody,
          licenseBasis: 'Original internal context.',
          contentHash: stableGenerationHash(reviewedBody),
        },
      ],
    },
    modelSelection: {
      providerVersionId: ids.provider,
      modelVersionId: ids.model,
      provider: 'mock',
      model: 'deterministic-content-v1',
      protocol: 'mock' as const,
      temperature: 0,
      timeoutMs: 30_000,
      maxOutputTokens: 8_000,
    },
    createdAt: '2026-08-31T08:05:00.000Z',
  }
}

describe('Execution Prompt Renderer', () => {
  it('freezes a complete stage request with exact Scheme, word and model', () => {
    const snapshot = renderContentGenerationExecution(executionInput())

    expect(snapshot.stages[0]?.renderedSystem).toContain('Content Domain Policy')
    expect(snapshot.stages[0]?.renderedUser).toContain('abandon')
    expect(snapshot.stages[0]?.renderedUser).toContain('questionsPerItem')
    expect(snapshot.modelSelection.modelVersionId).toBe(ids.model)
    expect(snapshot.snapshotHash).toMatch(/^[a-f0-9]{64}$/)
  })

  it('sends the tool-free execution policy instead of the shared platform policy', () => {
    const snapshot = renderContentGenerationExecution(executionInput())
    const renderedSystem = snapshot.stages[0]?.renderedSystem ?? ''

    expect(renderedSystem).toContain('Content Execution Policy')
    expect(renderedSystem).not.toContain('Platform Core Policy')
    expect(renderedSystem).not.toContain('工具循环')
    expect(snapshot.policy.platformVersion).toBe('content-execution-policy.v1')
    expect(snapshot.stages[0]?.renderedUser).not.toContain('下游内容包契约')
  })

  it('rejects the removed sources placeholder', () => {
    expect(() =>
      renderContentGenerationExecution({
        ...executionInput(),
        approvedScheme: frozenBeforeSourceRemoval(approvedScheme(), '{{word}} {{sources}}'),
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_STATE' }))
  })

  it('renders source-free word and v2 execution snapshots', () => {
    const snapshot = renderContentGenerationExecution(executionInput())
    expect(snapshot.schemaVersion).toBe('content-generation-execution.v2')
    expect(snapshot.word).not.toHaveProperty('source')
    expect(snapshot.stages[0]?.renderedUser).not.toContain('source')
  })

  it('rejects a word outside the immutable Selection Snapshot', () => {
    const input = executionInput()
    input.selection.wordIds = [id('f')]

    expect(() => renderContentGenerationExecution(input)).toThrow('不属于冻结 Selection Snapshot')
  })

  it('passes the frozen purpose name and guidance to the Worker prompt', () => {
    const renderedUser = renderContentGenerationExecution(executionInput()).stages[0]?.renderedUser

    expect(renderedUser).toContain(`为学习用途 {"name":"雅思","guidance":"${ieltsGuidance}"}`)
    expect(renderedUser).not.toContain(ieltsCode)
    expect(() =>
      renderContentGenerationExecution({ ...executionInput(), purposeCode: 'unknown' }),
    ).toThrow('学习用途不属于冻结 Approved Scheme')
  })

  it('renders only the current purpose requirements for a multi-purpose scheme', () => {
    const daily = '日常英语'
    const scheme = approvedScheme('雅思', '{{scheme}} {{purpose}}', [
      {
        name: daily,
        facts: testPurposeFacts(daily, {
          purposeGuidance: '日常对话场景，语言简单。',
          learningGoal: '在日常对话里自然使用目标词。',
          difficulty: 'B1',
          learningScenes: ['购物'],
          targetWords: [testWordReference(ids.word, 'abandon')],
        }),
      },
    ])
    const renderedUser =
      renderContentGenerationExecution({
        ...executionInput(),
        approvedScheme: scheme,
        purposeCode: resolveLearningPurpose(daily).code,
      }).stages[0]?.renderedUser ?? ''

    expect(renderedUser).toContain('在日常对话里自然使用目标词。')
    expect(renderedUser).toContain('"difficulty":"B1"')
    expect(renderedUser).toContain('购物')
    expect(renderedUser).not.toContain(ieltsGuidance)
    expect(renderedUser).not.toContain('在原创语境中理解并应用目标词。')
    expect(renderedUser).not.toContain('雅思')
    expect(renderedUser).not.toContain(resolveLearningPurpose(daily).code)
  })

  it('passes a custom confirmed purpose name to the frozen Worker prompt', () => {
    const purposeName = '日常英语'
    const snapshot = renderContentGenerationExecution({
      ...executionInput(),
      approvedScheme: approvedScheme(purposeName),
      purposeCode: resolveLearningPurpose(purposeName).code,
    })

    expect(snapshot.stages[0]?.renderedUser).toContain(`{"name":"${purposeName}","guidance"`)
  })

  it('renders the default execution template with the purpose and the goal only once', () => {
    const template =
      createDefaultContentPromptOperations()['execution.recipe.vocabulary-training.generate']
        ?.taskPromptTemplate
    if (!template) throw new Error('default execution template missing')
    const snapshot = renderContentGenerationExecution({
      ...executionInput(),
      approvedScheme: approvedScheme('雅思', template),
      purposeCode: ieltsCode,
    })
    const renderedUser = snapshot.stages[0]?.renderedUser ?? ''

    expect(renderedUser).toContain(
      `本次学习用途与要求：{"name":"雅思","guidance":"${ieltsGuidance}"}`,
    )
    expect(renderedUser).toContain('输出的任何字段都不要写出用途名称、考试名称或任何官方来源')
    expect(renderedUser).not.toContain('合法来源')
    expect(renderedUser).not.toContain('sourceId')
    expect(renderedUser).not.toContain('sourceName')
    expect(renderedUser).not.toContain('训练方向')
    expect(renderedUser.split(ieltsGuidance).length - 1).toBe(1)
    expect(renderedUser.split('在原创语境中理解并应用目标词。').length - 1).toBe(1)
    expect(renderedUser).not.toContain('batchBrief')
    expect(renderedUser).not.toContain('批次补充说明')
  })

  it('renders the operator note block only when a note is given', () => {
    const template = '{{scheme}}\n{{operatorNote}}'
    const withNote = renderContentGenerationExecution({
      ...executionInput(),
      approvedScheme: approvedScheme('雅思', template),
      purposeCode: ieltsCode,
      operatorNote: ' 例句更口语化 ',
    })
    const withoutNote = renderContentGenerationExecution({
      ...executionInput(),
      approvedScheme: approvedScheme('雅思', template),
      purposeCode: ieltsCode,
    })

    expect(withNote.stages[0]?.renderedUser).toContain(
      '运营补充说明（只能在冻结方案范围内细化；与方案冲突时以方案为准）："例句更口语化"',
    )
    expect(withNote.operatorNote).toEqual({
      text: '例句更口语化',
      hash: stableGenerationHash('例句更口语化'),
    })
    expect(withoutNote.stages[0]?.renderedUser).not.toContain('运营补充说明')
    expect(withoutNote.operatorNote).toBeUndefined()
    expect(withNote.inputHash).not.toBe(withoutNote.inputHash)
  })

  it('appends the operator note when the frozen template omits its variable', () => {
    const snapshot = renderContentGenerationExecution({
      ...executionInput(),
      approvedScheme: approvedScheme('雅思', '{{scheme}}'),
      purposeCode: ieltsCode,
      operatorNote: '阅读换成更短的句子',
    })

    expect(snapshot.stages[0]?.renderedUser).toContain('运营补充说明（只能在冻结方案范围内细化')
    expect(snapshot.stages[0]?.renderedUser).toContain('"阅读换成更短的句子"')
  })

  it('rejects a frozen template that still references the removed batch brief', () => {
    expect(() =>
      renderContentGenerationExecution({
        ...executionInput(),
        approvedScheme: approvedScheme('雅思', '{{scheme}} {{batchBrief}}'),
        purposeCode: ieltsCode,
      }),
    ).toThrow('Content Prompt 使用了未注册变量：batchBrief')
  })

  it('appends the creation card to a frozen template without its placeholder', () => {
    const renderedUser =
      renderContentGenerationExecution(executionInput()).stages[0]?.renderedUser ?? ''

    expect(renderedUser).toContain('本词创作卡')
    expect(renderedUser).toContain('内容场景：写作')
  })

  it('places the creation card where the template asks for it', () => {
    const template = '先看卡片：{{creationCard}}\n再看 {{scheme}} 与 {{word}}。'
    const renderedUser =
      renderContentGenerationExecution({
        ...executionInput(),
        approvedScheme: approvedScheme('雅思', template),
      }).stages[0]?.renderedUser ?? ''

    expect(renderedUser.startsWith('先看卡片：本词创作卡')).toBe(true)
    expect(renderedUser.split('本词创作卡').length - 1).toBe(1)
  })

  it.each(['B1', 'B2', 'C1'] as const)('describes only the frozen level %s', (difficulty) => {
    const scheme = approvedScheme('雅思', '{{difficultyGuide}}\n再看 {{scheme}} 与 {{word}}。')
    const [purpose] = scheme.contentSpec.purposes
    if (!purpose) throw new Error('purpose missing')
    purpose.difficulty = difficulty
    const { compilation, ...withoutHash } = scheme
    compilation.schemeHash = stableGenerationHash(withoutHash)
    const renderedUser =
      renderContentGenerationExecution({ ...executionInput(), approvedScheme: scheme }).stages[0]
        ?.renderedUser ?? ''

    expect(renderedUser.startsWith('难度要求：')).toBe(true)
    expect(renderedUser.split('难度要求：').length - 1).toBe(1)
    const described = ['B1', 'B2', 'C1'].filter((level) => renderedUser.includes(`- ${level}：`))
    expect(described).toEqual([difficulty])
  })

  it('appends the difficulty guide once to a frozen template without its placeholder', () => {
    const renderedUser =
      renderContentGenerationExecution(executionInput()).stages[0]?.renderedUser ?? ''

    expect(renderedUser.split('难度要求：').length - 1).toBe(1)
  })
})

describe('historical execution compatibility', () => {
  it('keeps stored v1 snapshots parseable for display', () => {
    const snapshot = renderContentGenerationExecution(executionInput())
    const historical = {
      ...snapshot,
      schemaVersion: 'content-generation-execution.v1',
      word: {
        ...snapshot.word,
        source: {
          sourceId: ids.source,
          kind: 'manual',
          name: 'Historical source',
          licenseNote: 'Original input',
          usageBasis: 'Original input',
        },
      },
    }
    expect(contentGenerationExecutionSnapshotSchema.parse(historical).schemaVersion).toBe(
      'content-generation-execution.v1',
    )
  })

  it('renders a historical v1 policy and frozen template as source-free v2 without mutating the scheme', () => {
    const legacyTemplate = `${LEGACY_RULE_2}\n${LEGACY_SOURCES_LINE}\n{{word}}`
    const scheme = approvedScheme()
    const historical = frozenBeforeSourceRemoval(scheme, legacyTemplate, {
      schemaVersion: 'approved-generation-scheme.v1',
      provenance: {
        ...scheme.provenance,
        agentConfiguration: {
          ...scheme.provenance.agentConfiguration,
          domainPolicy: { version: 'content-domain-policy.v1', hash: 'a'.repeat(64) },
        },
      },
    })
    expect(historical.promptArtifacts[0]?.taskPromptTemplate).toContain(LEGACY_SOURCES_LINE)
    const original = structuredClone(historical)
    // The renderer strips the frozen source line itself; no caller has to remember to.
    const input = { ...executionInput(), approvedScheme: historical }
    const first = renderContentGenerationExecution(input)
    expect(first).toEqual(renderContentGenerationExecution(input))
    expect(first.schemaVersion).toBe('content-generation-execution.v2')
    expect(first.policy.domainVersion).toBe('content-domain-policy.v2')
    expect(first.stages[0]?.taskPromptVersionId).toBe('content-stage.v1:source-free')
    expect(first.stages[0]?.renderedUser).toContain(SOURCE_FREE_RULE_2)
    expect(first.stages[0]?.renderedUser).not.toContain('合法来源')
    expect(first.word).not.toHaveProperty('source')
    expect(first.approvedSchemeHash).toBe(historical.compilation.schemeHash)
    expect(historical).toEqual(original)
  })
})
