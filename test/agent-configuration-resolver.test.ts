import { describe, expect, it } from 'vitest'
import {
  agentResolvedConfigurationSchema,
  type CopyVersionInput,
  resolveAgentConfiguration,
} from '@/modules/content/generation/agent-configuration-resolver'
import { evaluateClarificationStrategy } from '@/modules/content/generation/clarification-strategy-runtime'
import {
  createDefaultContentAgentProfile,
  createDefaultContentClarificationStrategy,
  createDefaultContentPromptOperations,
} from '@/modules/content/generation/default-content-agent'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import recordedDefaults from './fixtures/content-operations-agent-defaults.json'

const recipeScope = 'recipe:vocabulary-training.v1'
const executionOperation = 'execution.recipe.vocabulary-training.generate'

function copy(content: unknown, version = 1): CopyVersionInput {
  return { versionId: `00000000-0000-4000-8000-00000000000${version}`, version, content }
}

function resolveRecipe(content: unknown) {
  const result = resolveAgentConfiguration({ copies: { [recipeScope]: copy(content) } })
  const recipe = result.configuration.recipes[0]
  if (!recipe) throw new Error('recipe missing')
  const fact = (factId: string) => {
    const definition = recipe.strategy.factDefinitions.find((item) => item.factId === factId)
    if (!definition) throw new Error(`fact missing: ${factId}`)
    return definition
  }
  return { ...result, recipe, fact }
}

describe('agent configuration resolver', () => {
  it('rejects saved source placeholders and falls back to the source-free v2 default', () => {
    const result = resolveAgentConfiguration({
      copies: {
        [recipeScope]: copy({
          prompts: {
            [executionOperation]: { taskPromptTemplate: '{{word}}\n合法来源：{{sources}}' },
          },
        }),
      },
    })
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        path: `prompts.${executionOperation}.taskPromptTemplate`,
        code: 'VARIABLE_NOT_ALLOWED',
      }),
    )
    const operation = result.configuration.promptOperations[executionOperation]
    expect(operation).toEqual(recordedDefaults.promptOperations[executionOperation])
    expect(operation?.inputSchemaVersion).toBe('content-generation-execution.v2')
    expect(operation?.variableAllowlist).not.toContain('sources')
    expect(operation?.taskPromptTemplate).not.toContain('合法来源')
  })

  it('reproduces the recorded default configuration when no copy exists', () => {
    const { configuration, issues } = resolveAgentConfiguration()
    const [recipe] = configuration.recipes

    expect(issues).toEqual([])
    expect(configuration.profile).toEqual(recordedDefaults.profile)
    expect(recipe?.strategy).toEqual(recordedDefaults.clarificationStrategy)
    expect(configuration.promptOperations).toEqual(recordedDefaults.promptOperations)
    expect(configuration.intents).toEqual(recordedDefaults.intents)
    expect(recipe?.promptOperationKeys).toEqual(recordedDefaults.recipe.promptOperationKeys)
    expect(recipe?.configuration).toEqual({ schemaVersion: 'vocabulary-training-capability.v1' })
    expect(configuration.copyVersions).toEqual([
      { scope: 'agent', versionId: null, version: null, contentHash: null },
      { scope: recipeScope, versionId: null, version: null, contentHash: null },
    ])
  })

  it('keeps the default factories identical to the recorded configuration', () => {
    expect(createDefaultContentAgentProfile()).toEqual(recordedDefaults.profile)
    expect(createDefaultContentClarificationStrategy()).toEqual(
      recordedDefaults.clarificationStrategy,
    )
    expect(createDefaultContentPromptOperations()).toEqual(recordedDefaults.promptOperations)
  })

  it('applies partial agent copy and keeps every other field at its default', () => {
    const { configuration, issues } = resolveAgentConfiguration({
      copies: {
        agent: copy({
          identity: {
            roleName: '内容运营助手',
            interactionGuidelines: ['一次只问一个问题。', '先复述已确认的要求。'],
          },
          prompts: {
            'interaction.intent.wordbook.inspect': {
              taskPromptTemplate: '只根据词本工具结果回答：{{message}}',
            },
          },
        }),
      },
    })

    expect(issues).toEqual([])
    expect(configuration.profile.roleName).toBe('内容运营助手')
    expect(configuration.profile.interactionGuidelines).toEqual([
      '一次只问一个问题。',
      '先复述已确认的要求。',
    ])
    expect(configuration.profile.businessGoal).toBe(recordedDefaults.profile.businessGoal)
    expect(configuration.profile.allowedTools).toEqual(recordedDefaults.profile.allowedTools)
    expect(
      configuration.promptOperations['interaction.intent.wordbook.inspect']?.taskPromptTemplate,
    ).toBe('只根据词本工具结果回答：{{message}}')
    expect(
      configuration.promptOperations['interaction.intent.wordbook.inspect']?.repairPromptTemplate,
    ).toBe(
      recordedDefaults.promptOperations['interaction.intent.wordbook.inspect'].repairPromptTemplate,
    )
    expect(configuration.recipes[0]?.strategy).toEqual(recordedDefaults.clarificationStrategy)
  })

  it('applies recipe clarification copy without touching structure', () => {
    const { recipe, fact, issues } = resolveRecipe({
      facts: {
        learningPurposes: {
          displayName: '词本用途',
          description: '这本词本服务什么学习诉求。',
          suggestPrompt: '只在需要独立词本时建议用途。',
        },
        difficulty: { candidates: { B1: { label: '入门', description: '句子较短。' } } },
      },
    })

    expect(issues).toEqual([])
    expect(fact('learningPurposes')).toMatchObject({
      displayName: '词本用途',
      description: '这本词本服务什么学习诉求。',
      candidatePolicy: { source: 'llm_suggest', suggestPrompt: '只在需要独立词本时建议用途。' },
      scope: 'scheme',
      consumers: ['content.learningPurposes'],
      askAfter: [],
    })
    expect(fact('difficulty').candidatePolicy).toMatchObject({
      source: 'static_enum',
      candidates: [
        { value: 'B1', label: '入门', description: '句子较短。' },
        { value: 'B2', label: 'B2' },
        { value: 'C1', label: 'C1' },
      ],
    })
    expect(recipe.strategy.requirementGroups).toEqual(
      recordedDefaults.clarificationStrategy.requirementGroups,
    )
  })

  it('ignores requirement group copy saved before it was removed, without reporting it', () => {
    const { recipe, issues } = resolveRecipe({
      requirementGroups: {
        targetScope: {
          displayName: '生成目标',
          prompt: '要生成哪些单词？',
          alternatives: { explicitWords: { label: '我来指定单词' } },
        },
      },
    })

    expect(issues).toEqual([])
    expect(recipe.strategy.requirementGroups).toEqual(
      recordedDefaults.clarificationStrategy.requirementGroups,
    )
  })

  it('keeps reading snapshots frozen with requirement group copy under their recorded hash', () => {
    const current = resolveAgentConfiguration().configuration
    const legacy = structuredClone(current)
    for (const group of legacy.recipes[0]?.strategy.requirementGroups ?? []) {
      if (group.operator !== 'one_of') continue
      group.displayName = '生成目标'
      group.prompt = '请指定要生成的具体单词，或者说明数量和选词方向。'
      for (const alternative of group.alternatives) alternative.label = alternative.alternativeId
    }
    const frozenHash = stableGenerationHash(legacy)

    const parsed = agentResolvedConfigurationSchema.parse(legacy)

    expect(parsed).toEqual(legacy)
    expect(stableGenerationHash(parsed)).toBe(frozenHash)
    expect(frozenHash).not.toBe(stableGenerationHash(current))
  })

  it('preserves old frozen snapshots without description metadata and governs new wording', () => {
    const legacy = structuredClone(resolveAgentConfiguration().configuration)
    const recipe = legacy.recipes[0]
    if (!recipe) throw new Error('Missing recipe')
    recipe.strategy.factDefinitions = recipe.strategy.factDefinitions.filter(
      (fact) => fact.factId !== 'wordbookDescription',
    )
    const hash = stableGenerationHash(legacy)
    expect(stableGenerationHash(agentResolvedConfigurationSchema.parse(legacy))).toBe(hash)
    const current = resolveRecipe({
      facts: {
        wordbookDescription: {
          suggestPrompt: '概括整体定位，不超过 40 字。',
        },
      },
    })
    expect(current.fact('wordbookDescription')?.candidatePolicy).toMatchObject({
      source: 'llm_suggest',
      suggestPrompt: '概括整体定位，不超过 40 字。',
    })
    expect(
      current.recipe.strategy.requirementGroups.flatMap((group) =>
        group.operator === 'all_of'
          ? group.factIds
          : group.alternatives.flatMap((alternative) => alternative.factIds),
      ),
    ).not.toContain('wordbookDescription')
  })

  it('ignores removed or unknown fields and reports them', () => {
    const result = resolveAgentConfiguration({
      copies: {
        agent: copy({
          identity: { mood: '热情' },
          prompts: { [executionOperation]: { taskPromptTemplate: '{{scheme}}' } },
          allowedTools: ['get_task_summary'],
        }),
        [recipeScope]: copy({
          facts: { retiredFact: { displayName: '旧问题' }, learningGoal: { consumers: [] } },
        }),
        'recipe:sales-script.v1': copy({}),
      },
    })

    expect(result.issues.map(({ scope, path, code }) => ({ scope, path, code }))).toEqual(
      expect.arrayContaining([
        { scope: 'recipe:sales-script.v1', path: '', code: 'UNKNOWN_SCOPE' },
        { scope: 'agent', path: 'allowedTools', code: 'UNKNOWN_FIELD' },
        { scope: 'agent', path: 'identity.mood', code: 'UNKNOWN_FIELD' },
        { scope: 'agent', path: `prompts.${executionOperation}`, code: 'UNKNOWN_FIELD' },
        { scope: recipeScope, path: 'facts.retiredFact', code: 'UNKNOWN_FIELD' },
        { scope: recipeScope, path: 'facts.learningGoal.consumers', code: 'UNKNOWN_FIELD' },
      ]),
    )
    expect(result.configuration).toEqual(
      resolveAgentConfiguration({
        copies: {
          agent: copy({
            identity: { mood: '热情' },
            prompts: { [executionOperation]: { taskPromptTemplate: '{{scheme}}' } },
            allowedTools: ['get_task_summary'],
          }),
          [recipeScope]: copy({
            facts: { retiredFact: { displayName: '旧问题' }, learningGoal: { consumers: [] } },
          }),
        },
      }).configuration,
    )
    expect(result.configuration.profile.allowedTools).toEqual(recordedDefaults.profile.allowedTools)
    expect(result.configuration.promptOperations[executionOperation]?.taskPromptTemplate).toBe(
      recordedDefaults.promptOperations[executionOperation].taskPromptTemplate,
    )
  })

  it('narrows ranges inside the code limits and falls back when a range crosses them', () => {
    const narrowed = resolveRecipe({ facts: { readingLength: { range: { min: 80, max: 300 } } } })
    expect(narrowed.issues).toEqual([])
    expect(narrowed.fact('readingLength').validation).toMatchObject({ min: 80, max: 300 })
    expect(
      evaluateClarificationStrategy(narrowed.recipe.strategy, {
        readingLength: { min: 50, max: 400 },
      }).issues.some((issue) => issue.factId === 'readingLength'),
    ).toBe(true)

    for (const [range, code] of [
      [{ min: 80, max: 1_200 }, 'OUT_OF_RANGE'],
      [{ min: 300, max: 80 }, 'INVALID_VALUE'],
      [{ min: 80.5, max: 300 }, 'INVALID_VALUE'],
      ['80-300', 'INVALID_VALUE'],
    ] as const) {
      const result = resolveRecipe({ facts: { readingLength: { range } } })
      expect(result.issues).toEqual([
        expect.objectContaining({ path: 'facts.readingLength.range', code }),
      ])
      expect(result.fact('readingLength').validation).toMatchObject({ min: 50, max: 1_000 })
    }

    const notRanged = resolveRecipe({ facts: { learningGoal: { range: { min: 1, max: 2 } } } })
    expect(notRanged.issues).toEqual([
      expect.objectContaining({ path: 'facts.learningGoal.range', code: 'UNKNOWN_FIELD' }),
    ])
  })

  it('falls back to defaults for copy saved against the retired direction fact and variable', () => {
    const result = resolveAgentConfiguration({
      copies: {
        [recipeScope]: copy({
          facts: {
            targetDirections: {
              displayName: '训练方向',
              description: '决定建几本词本、每本面向哪个训练场景。',
            },
          },
          prompts: {
            [executionOperation]: {
              taskPromptTemplate: '本次训练方向：{{direction}}\n{{scheme}}',
            },
          },
        }),
      },
    })

    expect(result.issues.map(({ path, code }) => ({ path, code }))).toEqual(
      expect.arrayContaining([
        { path: 'facts.targetDirections', code: 'UNKNOWN_FIELD' },
        { path: `prompts.${executionOperation}.taskPromptTemplate`, code: 'VARIABLE_NOT_ALLOWED' },
      ]),
    )
    const [recipe] = result.configuration.recipes
    expect(recipe?.strategy).toEqual(recordedDefaults.clarificationStrategy)
    expect(result.configuration.promptOperations[executionOperation]).toEqual(
      recordedDefaults.promptOperations[executionOperation],
    )
  })

  it('rejects templates that use variables outside the allowlist', () => {
    const result = resolveAgentConfiguration({
      copies: {
        [recipeScope]: copy({
          prompts: {
            [executionOperation]: {
              taskPromptTemplate: '当前词条：{{word}}；参考：{{apiResponse}}',
              repairPromptTemplate: '只修复：{{candidate}}',
            },
          },
        }),
      },
    })

    expect(result.issues.map(({ path, code }) => ({ path, code }))).toEqual([
      { path: `prompts.${executionOperation}.taskPromptTemplate`, code: 'VARIABLE_NOT_ALLOWED' },
      {
        path: `prompts.${executionOperation}.repairPromptTemplate`,
        code: 'REPAIR_INPUT_INCOMPLETE',
      },
    ])
    expect(result.configuration.promptOperations[executionOperation]).toEqual(
      recordedDefaults.promptOperations[executionOperation],
    )
  })

  it('enables and disables registered candidates only', () => {
    const disabled = resolveRecipe({
      facts: { difficulty: { candidates: { C1: { enabled: false } } } },
    })
    expect(disabled.issues).toEqual([])
    expect(disabled.fact('difficulty').validation).toEqual({ type: 'enum', values: ['B1', 'B2'] })
    expect(disabled.fact('difficulty').candidatePolicy).toMatchObject({
      source: 'static_enum',
      candidates: [{ value: 'B1' }, { value: 'B2' }],
    })

    const tooFew = resolveRecipe({
      facts: { difficulty: { candidates: { B1: { enabled: false }, C1: { enabled: false } } } },
    })
    expect(tooFew.issues).toEqual([
      expect.objectContaining({
        path: 'facts.difficulty.candidates',
        code: 'INSUFFICIENT_CANDIDATES',
      }),
    ])
    expect(tooFew.fact('difficulty').validation).toEqual({
      type: 'enum',
      values: ['B1', 'B2', 'C1'],
    })

    const unknown = resolveRecipe({
      facts: { difficulty: { candidates: { A2: { label: 'A2' } } } },
    })
    expect(unknown.issues).toEqual([
      expect.objectContaining({
        path: 'facts.difficulty.candidates.A2',
        code: 'UNKNOWN_CANDIDATE',
      }),
    ])
  })

  it('rejects unsafe or empty text and keeps the default', () => {
    const result = resolveAgentConfiguration({
      copies: {
        agent: copy({
          identity: { roleName: '  ', systemPromptFragment: '请复制雅思官方真题作为练习。' },
        }),
      },
    })

    expect(result.issues.map(({ path, code }) => ({ path, code }))).toEqual([
      { path: 'identity.roleName', code: 'INVALID_VALUE' },
      { path: 'identity.systemPromptFragment', code: 'SAFETY_VIOLATION' },
    ])
    expect(result.configuration.profile).toEqual(recordedDefaults.profile)
  })

  it('ignores audio requirements on historical copy', () => {
    const result = resolveRecipe({ parameters: { tts: { autoGenerateByDefault: true } } })
    expect(result.issues).toEqual([])
    expect(result.recipe.configuration).toEqual({
      schemaVersion: 'vocabulary-training-capability.v1',
    })
    expect(result.recipe.configuration).not.toHaveProperty('tts')
  })

  it('keeps scopes independent and records only the copy versions that were supplied', () => {
    const recipeOnly = resolveAgentConfiguration({
      copies: { [recipeScope]: copy({ facts: { learningGoal: { displayName: '能力目标' } } }, 3) },
    })
    expect(recipeOnly.configuration.profile).toEqual(recordedDefaults.profile)
    expect(recipeOnly.configuration.copyVersions).toEqual([
      { scope: 'agent', versionId: null, version: null, contentHash: null },
      {
        scope: recipeScope,
        versionId: '00000000-0000-4000-8000-000000000003',
        version: 3,
        contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    ])

    const agentOnly = resolveAgentConfiguration({
      copies: { agent: copy({ identity: { roleName: '助手' } }) },
    })
    expect(agentOnly.configuration.recipes[0]?.strategy).toEqual(
      recordedDefaults.clarificationStrategy,
    )
  })

  it('produces a stable hash for equivalent input and a new hash for changed copy', () => {
    const first = resolveAgentConfiguration({
      copies: { agent: copy({ identity: { roleName: '助手', businessGoal: '整理内容要求。' } }) },
    })
    const reordered = resolveAgentConfiguration({
      copies: { agent: copy({ identity: { businessGoal: '整理内容要求。', roleName: '助手' } }) },
    })
    const changed = resolveAgentConfiguration({
      copies: {
        agent: copy({ identity: { roleName: '内容助手', businessGoal: '整理内容要求。' } }),
      },
    })

    expect(reordered.configurationHash).toBe(first.configurationHash)
    expect(changed.configurationHash).not.toBe(first.configurationHash)
    expect(resolveAgentConfiguration().configurationHash).toBe(
      resolveAgentConfiguration().configurationHash,
    )
  })
})
