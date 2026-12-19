import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentCopyWorkbench, clarificationFollowUp } from '@/components/agent/agent-copy-workbench'
import {
  changedCopyPaths,
  copyDiffEntries,
  copyPathLabel,
  pruneCopyOverrides,
} from '@/modules/content/generation/agent-copy-diff'
import type {
  AgentCopyFactDto,
  AgentCopyRequirementGroupDto,
  AgentCopyScopeDto,
  AgentCopyWorkbenchDto,
} from '@/modules/content/generation/agent-copy-service'
import { defaultAgentIdentityCopy } from '@/modules/content/generation/content-operations-definition'
import {
  promptTemplateSegments,
  undeclaredTemplateVariables,
} from '@/modules/content/generation/prompt-template-preview'

const navigation = vi.hoisted(() => ({ query: '' }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(navigation.query),
}))
beforeEach(() => {
  navigation.query = ''
})
vi.mock('@/app/dashboard/(protected)/settings/agent/copy-actions', () => ({
  listAgentCopyHistoryAction: vi.fn(),
  restoreAgentCopyAction: vi.fn(),
  saveAgentCopyAction: vi.fn(),
}))

const routePrompt = {
  taskPromptTemplate: '分析本轮消息：{{message}}',
  repairPromptTemplate: '候选：{{candidate}}\n错误：{{errors}}',
}

function agentScope(overrides: Partial<AgentCopyScopeDto> = {}): AgentCopyScopeDto {
  const effective = {
    identity: { ...defaultAgentIdentityCopy, roleName: '内容助手' },
    prompts: { 'interaction.intent.route': routePrompt },
  }
  return {
    scope: 'agent',
    label: '助手身份',
    currentVersion: {
      id: '00000000-0000-4000-8000-000000000001',
      version: 3,
      createdAt: '2026-09-25T02:00:00.000Z',
      createdBy: '运营编辑',
      changedPaths: ['identity.roleName'],
    },
    content: { identity: { roleName: '内容助手' } },
    issues: [],
    effective,
    defaults: { ...effective, identity: defaultAgentIdentityCopy },
    promptOperations: [
      {
        key: 'interaction.intent.route',
        label: '识别目标',
        kind: 'interaction',
        variables: ['message', 'conversation', 'pendingClarification'],
        repairVariables: ['candidate', 'errors'],
      },
    ],
    clarification: null,
    ...overrides,
  }
}

function workbench(overrides: Partial<AgentCopyWorkbenchDto> = {}): AgentCopyWorkbenchDto {
  return {
    canWrite: true,
    scopes: [
      agentScope(),
      {
        scope: 'recipe:vocabulary-training.v1',
        label: '单词训练',
        currentVersion: null,
        content: {},
        issues: [],
        effective: { prompts: {} },
        defaults: { prompts: {} },
        promptOperations: [],
        clarification: { facts: [], groups: [] },
      },
    ],
    promptPreview: {
      policy: '平台安全策略（platform-core-policy.v1）',
      samples: { message: '示例消息' },
    },
    technical: {
      definitionVersion: 'content-operations-definition.v1',
      platformPolicyVersion: 'platform-core-policy.v1',
      domainPolicyVersion: 'content-domain-policy.v2',
      intents: [{ intentKey: 'content.generate', toolKeys: ['get_scheme_context'] }],
    },
    ...overrides,
  }
}

describe('agent copy workbench', () => {
  it('renders editable identity copy with the current version, scopes and save bar', () => {
    const html = renderToStaticMarkup(<AgentCopyWorkbench data={workbench()} />)

    expect(html).toContain('助手配置')
    expect(html).toContain('当前 v3')
    expect(html).toContain('运营编辑')
    expect(html).toContain('value="内容助手"')
    expect(html).toContain('添加准则')
    expect(html).toContain('单词训练')
    expect(html).toContain('Prompt 模板')
    expect(html).toContain('检查并保存')
    expect(html).toContain('没有未保存的修改')
  })

  it('opens a bookmarked prompt operation without rendering identity inputs', () => {
    navigation.query = 'scope=agent&section=prompts&operation=interaction.intent.wordbook.inspect'
    const first = agentScope()
    const html = renderToStaticMarkup(
      <AgentCopyWorkbench
        data={workbench({
          scopes: [
            agentScope({
              effective: {
                ...first.effective,
                prompts: {
                  'interaction.intent.route': routePrompt,
                  'interaction.intent.wordbook.inspect': {
                    taskPromptTemplate: '查询词本 {{message}}',
                    repairPromptTemplate: '修复 {{errors}}',
                  },
                },
              },
              promptOperations: [
                ...first.promptOperations,
                {
                  key: 'interaction.intent.wordbook.inspect',
                  label: '词本查询',
                  kind: 'interaction',
                  variables: ['message'],
                  repairVariables: ['errors'],
                },
              ],
            }),
          ],
        })}
      />,
    )
    expect(html).toContain('查询词本 {{message}}')
    expect(html).toContain('示例消息')
    expect(html).toContain('平台安全策略')
    expect(html).not.toContain('id="agent-role-name"')
    expect(html).not.toContain('role="tablist"')
    expect(html).toContain('模板用途')
  })

  it('falls back safely when the requested scope or section is unavailable', () => {
    navigation.query = 'scope=unknown&section=parameters'
    const html = renderToStaticMarkup(<AgentCopyWorkbench data={workbench()} />)
    expect(html).toContain('value="内容助手"')
    expect(html).toContain('当前 v3')
    expect(html).not.toContain('内容生成后默认自动生成音频')
  })

  it('keeps recipe navigation independent of the first scope and shows empty clarification rows', () => {
    navigation.query = 'scope=recipe%3Avocabulary-training.v1&section=clarification'
    const html = renderToStaticMarkup(<AgentCopyWorkbench data={workbench()} />)
    expect(html).toContain('暂无澄清问题。')
    expect(html).toContain('colSpan="6"')
    expect(html).not.toContain('id="agent-role-name"')
  })

  it('falls back to the first prompt operation for an invalid bookmarked operation', () => {
    navigation.query = 'scope=agent&section=prompts&operation=unknown'
    const html = renderToStaticMarkup(<AgentCopyWorkbench data={workbench()} />)
    expect(html).toContain('分析本轮消息：{{message}}')
    expect(html).toContain('修复模板')
    expect(html).toContain('示例消息')
  })

  it('renders read-only fields without a save bar when the role cannot write', () => {
    const html = renderToStaticMarkup(<AgentCopyWorkbench data={workbench({ canWrite: false })} />)

    expect(html).not.toContain('检查并保存')
    expect(html).toMatch(/id="agent-role-name"[^>]*disabled/)
  })

  it('lists copy that needs attention with readable field names', () => {
    const html = renderToStaticMarkup(
      <AgentCopyWorkbench
        data={workbench({
          scopes: [
            agentScope({
              issues: [
                { path: 'identity.roleName', message: '不能为空，已使用默认值' },
                {
                  path: 'prompts.interaction.intent.route.taskPromptTemplate',
                  message: '使用了不可用的变量：foo，已使用默认模板',
                },
              ],
            }),
          ],
        })}
      />,
    )

    expect(html).toContain('2 处配置需要处理')
    expect(html).toContain('角色名称：不能为空，已使用默认值')
    expect(html).toContain('识别目标 · 主模板：使用了不可用的变量：foo')
  })

  it('shows the default configuration state before any version is saved', () => {
    const html = renderToStaticMarkup(
      <AgentCopyWorkbench
        data={workbench({ scopes: [agentScope({ currentVersion: null, content: {} })] })}
      />,
    )

    expect(html).toContain('当前使用默认配置')
  })
})

const clarificationFact = (
  factId: string,
  scope: 'scheme' | 'purpose',
  extra: Partial<AgentCopyFactDto> = {},
): AgentCopyFactDto => ({
  factId,
  scope,
  valueType: 'text',
  source: 'llm_suggest',
  askAfter: [],
  consumers: ['content.goal'],
  rangeLimits: null,
  candidateValues: null,
  ...extra,
})

const clarificationGroups: AgentCopyRequirementGroupDto[] = [
  {
    groupId: 'targetScope',
    label: '生成目标',
    scope: 'purpose',
    factIds: ['targetWords', 'requestedWordCount', 'selectionCriteria'],
    alternatives: [
      { alternativeId: 'explicitWords', factIds: ['targetWords'] },
      { alternativeId: 'selectByCriteria', factIds: ['requestedWordCount', 'selectionCriteria'] },
    ],
    defaultAlternativeId: null,
  },
  {
    groupId: 'wordbookDestination',
    label: '词本去向',
    scope: 'purpose',
    factIds: ['wordbookName', 'targetWordbook'],
    alternatives: [
      { alternativeId: 'newWordbook', factIds: ['wordbookName'] },
      { alternativeId: 'existingWordbook', factIds: ['targetWordbook'] },
    ],
    defaultAlternativeId: 'newWordbook',
  },
  {
    groupId: 'trainingFormat',
    label: '训练形式',
    scope: 'scheme',
    factIds: ['readingLength', 'difficulty'],
    alternatives: null,
    defaultAlternativeId: null,
  },
]

describe('recipe clarification editor', () => {
  it('lists clarification questions in ask order with their group, without group copy blocks', () => {
    const fact = (displayName: string) => ({ displayName, description: `${displayName}说明` })
    const recipeEffective = {
      facts: {
        readingLength: {
          ...fact('阅读长度'),
          suggestPrompt: '建议词数范围。',
          range: { min: 80, max: 300 },
        },
        difficulty: {
          ...fact('语言难度'),
          candidates: {
            B1: { label: 'B1', description: '直接', enabled: true },
            C1: { label: 'C1', description: '复杂', enabled: false },
          },
        },
        targetWords: fact('指定单词'),
        requestedWordCount: fact('单词数量'),
        selectionCriteria: fact('选词方向'),
        wordbookName: fact('词本名称'),
        targetWordbook: fact('目标词本'),
        wordListSource: fact('现成词表出处'),
      },
      prompts: {},
    }
    const html = renderToStaticMarkup(
      <AgentCopyWorkbench
        data={workbench({
          scopes: [
            {
              scope: 'recipe:vocabulary-training.v1',
              label: '单词训练',
              currentVersion: null,
              content: {},
              issues: [{ path: 'facts.readingLength.range', message: '只能在 50–1000 之间' }],
              effective: recipeEffective,
              defaults: recipeEffective,
              promptOperations: [],
              clarification: {
                facts: [
                  clarificationFact('readingLength', 'scheme', {
                    valueType: 'number_range',
                    rangeLimits: { min: 50, max: 1000, integer: true },
                  }),
                  clarificationFact('wordListSource', 'purpose', { source: 'none' }),
                  clarificationFact('difficulty', 'scheme', {
                    valueType: 'enum',
                    source: 'static_enum',
                    candidateValues: ['B1', 'C1'],
                  }),
                  clarificationFact('targetWords', 'purpose', {
                    valueType: 'entity_ref_list',
                    source: 'none',
                  }),
                  clarificationFact('requestedWordCount', 'purpose', { valueType: 'number' }),
                  clarificationFact('selectionCriteria', 'purpose'),
                  clarificationFact('wordbookName', 'purpose'),
                  clarificationFact('targetWordbook', 'purpose', {
                    valueType: 'entity_ref',
                    source: 'none',
                  }),
                ],
                groups: clarificationGroups,
              },
            },
          ],
        })}
      />,
    )

    expect(html).not.toContain('开场提问')
    expect(html).not.toContain('提问语')
    expect(html).toContain('所属问题')
    expect(html).toContain('搜索澄清问题')
    const order = ['指定单词', '目标词本', '阅读长度', '现成词表出处'].map((name) =>
      html.indexOf(`>${name}<`),
    )
    expect(order.every((index) => index >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(html).toContain('1. 生成目标')
    expect(html).toContain('每个用途 · 二选一 · 默认路径')
    expect(html).toContain('每个用途 · 不主动追问')
    expect(html).toContain('targetWordbook')
    expect(html).toContain('需要处理')
    expect(html).toContain('阅读长度 · 取值范围：只能在 50–1000 之间')
  })

  it('previews the follow-up only for Facts of a one-of group without a default path', () => {
    const names = {
      targetWords: '单词清单',
      requestedWordCount: '单词数量',
      selectionCriteria: '选词方向',
      wordbookName: '词本名称',
    }

    expect(clarificationFollowUp('requestedWordCount', clarificationGroups, names)).toBe(
      '请提供单词清单，或者说明单词数量和选词方向。',
    )
    expect(clarificationFollowUp('targetWords', clarificationGroups, names)).toBe(
      '请提供单词清单，或者说明单词数量和选词方向。',
    )
    expect(clarificationFollowUp('wordbookName', clarificationGroups, names)).toBeNull()
    expect(clarificationFollowUp('readingLength', clarificationGroups, names)).toBeNull()
  })
})

describe('agent copy diff helpers', () => {
  it('reports leaf field paths even when the previous version lacks the section', () => {
    expect(changedCopyPaths({}, { identity: { roleName: '助手' } })).toEqual(['identity.roleName'])
    expect(
      changedCopyPaths(
        { identity: { interactionGuidelines: ['a'] } },
        { identity: { interactionGuidelines: ['a', 'b'] } },
      ),
    ).toEqual(['identity.interactionGuidelines'])
    expect(copyPathLabel('identity.interactionGuidelines.1')).toBe('交互准则第 2 条')
    expect(changedCopyPaths({ parameters: { tts: { requiredSlots: ['old'] } } }, {})).toEqual([])
    const context = { factNames: { difficulty: '语言难度' } }
    expect(copyPathLabel('facts.difficulty.candidates.C1.enabled', context)).toBe(
      '语言难度 · 候选 C1 · 启用状态',
    )
    expect(
      changedCopyPaths(
        { requirementGroups: { targetScope: { prompt: '旧提问语' } } },
        { facts: { difficulty: { displayName: '难度' } } },
      ),
    ).toEqual(['facts.difficulty.displayName'])
  })

  it('keeps before and after values for keys that contain dots', () => {
    expect(
      copyDiffEntries(
        { prompts: { 'interaction.intent.route': routePrompt } },
        {
          prompts: {
            'interaction.intent.route': {
              ...routePrompt,
              taskPromptTemplate: '新模板 {{message}}',
            },
          },
        },
      ),
    ).toEqual([
      {
        path: 'prompts.interaction.intent.route.taskPromptTemplate',
        before: routePrompt.taskPromptTemplate,
        after: '新模板 {{message}}',
      },
    ])
    expect(
      copyPathLabel('prompts.execution.recipe.vocabulary-training.generate.repairPromptTemplate'),
    ).toBe('生成单词内容 · 修复模板')
  })

  it('stores only the values that differ from the code defaults', () => {
    const defaults = {
      identity: { roleName: '默认', businessGoal: '目标' },
      prompts: { route: { taskPromptTemplate: 'A', repairPromptTemplate: 'B' } },
    }
    expect(
      pruneCopyOverrides(
        {
          identity: { roleName: '默认', businessGoal: '新目标' },
          prompts: { route: { taskPromptTemplate: 'A', repairPromptTemplate: 'B' } },
        },
        defaults,
      ),
    ).toEqual({ identity: { businessGoal: '新目标' } })
    expect(pruneCopyOverrides(defaults, defaults)).toEqual({})
  })
})

describe('prompt template preview', () => {
  it('splits templates into text and variables and flags undeclared variables', () => {
    expect(promptTemplateSegments('请处理 {{message}} 和 {{ secret }}', ['message'])).toEqual([
      { kind: 'text', text: '请处理 ' },
      { kind: 'variable', name: 'message', allowed: true },
      { kind: 'text', text: ' 和 ' },
      { kind: 'variable', name: 'secret', allowed: false },
    ])
    expect(undeclaredTemplateVariables('{{a}}{{b}}{{a}}{{c}}', ['a'])).toEqual(['b', 'c'])
  })
})
