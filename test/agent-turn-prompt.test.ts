import { describe, expect, it } from 'vitest'
import {
  agentConfigurationPromptVersionId,
  resolveAgentConfiguration,
} from '@/modules/content/generation/agent-configuration-resolver'
import { compileAgentTurnPrompt } from '@/modules/content/generation/agent-turn-prompt'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import { defaultResolvedAgentConfiguration } from './fixtures/agent-configuration'

describe('Agent Turn Prompt Compiler', () => {
  it('compiles a complete policy, strategy, fact state and output boundary', () => {
    const { configuration, configurationHash } = defaultResolvedAgentConfiguration()
    const request = compileAgentTurnPrompt({
      configuration,
      configurationHash,
      confirmedFacts: { requestedWordCount: 100 },
      suggestions: [],
      recentMessages: [],
      userMessage: '生成 100 个雅思写作词汇',
    })

    expect(request.system).toContain('Platform Core Policy')
    expect(request.system).toContain('Content Domain Policy')
    expect(request.system).toContain('targetWords')
    expect(request.system).toContain('requestedWordCount')
    expect(request.system).toContain('suggestion 绝不能自动确认')
    expect(request.system).toContain('"schemaVersion":"agent-turn-output.v1"')
    expect(request.system).toContain('"responseText"')
    expect(request.system).toContain('"factObservations"')
    expect(request.system).toContain('"unsupportedRequests"')
    expect(request.system).toContain('不得使用 extractedFacts')
    expect(request.messages.at(-1)).toEqual({
      role: 'user',
      content: '生成 100 个雅思写作词汇',
    })
    expect(request.provenance.configuration).toMatchObject({
      schemaVersion: 'agent-configuration-ref.v1',
      configurationHash,
      definition: configuration.definition,
      copyVersions: configuration.copyVersions,
    })
    expect(request.provenance.promptVersionId).toBe(
      agentConfigurationPromptVersionId(configurationHash),
    )
    expect(request.repairPrompt).toEqual({
      template: configuration.promptOperations['interaction.intent.route']?.repairPromptTemplate,
      variableAllowlist: ['candidate', 'errors'],
    })
    expect(request.renderedPromptHash).toMatch(/^[a-f0-9]{64}$/)
  })

  it('asks for a declared intent and a first understanding step only when the tools are frozen in', () => {
    const { configuration, configurationHash } = defaultResolvedAgentConfiguration()
    const input = {
      suggestions: [],
      confirmedFacts: {},
      recentMessages: [],
      userMessage: '现在有几个词本了?',
    }
    const current = compileAgentTurnPrompt({ ...input, configuration, configurationHash })
    expect(current.system).toContain('"intent":"content.generate | wordbook.inspect')
    expect(current.system).toContain('每轮先调用 understand_request')
    expect(current.system).toContain('查询类意图')
    expect(current.system).toContain('不能直接输出 Markdown 或纯文本')

    // An Objective frozen before the query tools existed keeps the generation-only contract.
    const legacyTools = configuration.profile.allowedTools.filter(
      (tool) => !['understand_request', 'list_wordbooks', 'list_tasks'].includes(tool),
    )
    const legacyConfiguration = {
      ...configuration,
      profile: { ...configuration.profile, allowedTools: legacyTools },
    }
    const legacy = compileAgentTurnPrompt({
      ...input,
      configuration: legacyConfiguration,
      configurationHash: stableGenerationHash(legacyConfiguration),
    })
    expect(legacy.system).not.toContain('"intent"')
    expect(legacy.system).not.toContain('understand_request')
    expect(legacy.allowedTools).toEqual(legacyTools)
  })

  it('uses operator copy frozen in the Conversation configuration', () => {
    const { configuration, configurationHash } = resolveAgentConfiguration({
      copies: {
        agent: {
          versionId: '00000000-0000-4000-8000-000000000001',
          version: 1,
          content: { identity: { roleName: '词汇内容助手' } },
        },
      },
    })
    const request = compileAgentTurnPrompt({
      configuration,
      configurationHash,
      confirmedFacts: {},
      suggestions: [],
      recentMessages: [],
      userMessage: '生成内容',
    })

    expect(request.system).toContain('词汇内容助手')
  })

  it('fails when the configuration no longer matches the Conversation hash', () => {
    const { configuration, configurationHash } = defaultResolvedAgentConfiguration()
    expect(() =>
      compileAgentTurnPrompt({
        configuration: {
          ...configuration,
          profile: { ...configuration.profile, roleName: '被原地修改的角色' },
        },
        configurationHash,
        confirmedFacts: {},
        suggestions: [],
        recentMessages: [],
        userMessage: '生成内容',
      }),
    ).toThrow('助手配置与 hash 不一致')
  })

  it('tells the model which questions follow the purpose list while that list is pending', () => {
    const { configuration, configurationHash } = defaultResolvedAgentConfiguration()
    const compile = (confirmedFacts: Record<string, unknown>) =>
      compileAgentTurnPrompt({
        configuration,
        configurationHash,
        confirmedFacts,
        suggestions: [],
        recentMessages: [],
        userMessage: '帮我做一本雅思词本',
      }).system

    const first = compile({})
    const upcoming = first
      .split('"upcoming":{"afterConfirming":"learningPurposes","scope":"purpose"')[1]
      ?.split('\n')[0]
    const upcomingFactIds = [...(upcoming ?? '').matchAll(/"factId":"(\w+)"/gu)].map(
      (match) => match[1],
    )
    expect(upcomingFactIds).toEqual([
      'purposeGuidance',
      'learningGoal',
      'wordbookName',
      'wordbookTitleEn',
      'difficulty',
      'learningScenes',
    ])
    expect(first).toContain('不要提前为选词')

    expect(compile({ learningPurposes: ['雅思词汇'] })).not.toContain('"upcoming":')
  })
})
