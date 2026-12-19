import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

function required(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for database integration tests`)
  return value
}

function connectionUrl(role: string, password: string) {
  const url = new URL('postgres://localhost')
  url.username = role
  url.password = password
  url.hostname = required('CONTEXTA_DATABASE_HOST')
  url.port = required('CONTEXTA_DATABASE_PORT')
  url.pathname = required('CONTEXTA_DATABASE_NAME')
  url.searchParams.set('search_path', process.env.CONTEXTA_TEST_SCHEMA ?? 'public')
  return url.toString()
}

const appUrl = connectionUrl(required('CONTEXTA_APP_ROLE'), required('CONTEXTA_APP_PASSWORD'))
process.env.DATABASE_URL = appUrl
process.env.BETTER_AUTH_SECRET ??= 'integration-test-secret-at-least-32-characters'

const sql = postgres(appUrl, { max: 1 })
let adminUserId = ''
const conversationIds: string[] = []

type CopyService = typeof import('@/modules/content/generation/agent-copy-service')
type SchemeAgent = typeof import('@/modules/content/generation/scheme-agent-service')
let copyService: CopyService
let schemeAgent: SchemeAgent

function actor(role: 'admin' | 'publisher' | 'editor' = 'admin') {
  return { adminUserId, role, requestId: 'req_agent_copy_integration' }
}

async function clearCopy() {
  await sql`delete from agent_copy_scopes`
  await sql`delete from agent_copy_versions`
}

beforeAll(async () => {
  ;[copyService, schemeAgent] = await Promise.all([
    import('@/modules/content/generation/agent-copy-service'),
    import('@/modules/content/generation/scheme-agent-service'),
  ])
  const [admin] = await sql<Array<{ id: string }>>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!admin) throw new Error('The integration database requires an administrator')
  adminUserId = admin.id
})

beforeEach(async () => {
  await clearCopy()
})

afterAll(async () => {
  for (const id of conversationIds) {
    await sql`delete from agent_conversation_objectives where conversation_id = ${id}`
    await sql`delete from agent_conversations where id = ${id}`
  }
  await clearCopy()
  await sql.end()
})

describe('agent copy configuration', () => {
  it('applies a saved copy immediately to new Conversations only', async () => {
    const before = await schemeAgent.createSchemeAgentConversation({}, actor())
    conversationIds.push(before.id)

    const saved = await copyService.saveAgentCopyVersion(
      {
        scope: 'agent',
        expectedCurrentVersionId: null,
        content: { identity: { roleName: '集成测试助手' } },
      },
      actor(),
    )
    expect(saved.version).toBe(1)

    const after = await schemeAgent.createSchemeAgentConversation({}, actor())
    conversationIds.push(after.id)
    expect(after.agentConfiguration.profile.roleName).toBe('集成测试助手')
    expect(before.agentConfiguration.profile.roleName).not.toBe('集成测试助手')

    const workbench = await copyService.getAgentCopyWorkbench(actor('editor'))
    expect(
      workbench.scopes.find((scope) => scope.scope === 'agent')?.effective.identity,
    ).toMatchObject({ roleName: '集成测试助手' })
    expect(workbench.scopes.find((scope) => scope.scope === 'agent')?.currentVersion).toMatchObject(
      { id: saved.id, version: 1, changedPaths: ['identity.roleName'] },
    )
  })

  it('keeps an Objective on its configuration and gives the next one the saved copy', async () => {
    const objectives = await import('@/modules/agent/conversation-objective-service')
    const roleNameOf = (configuration: unknown) =>
      (configuration as { profile: { roleName: string } }).profile.roleName
    const conversation = await schemeAgent.createSchemeAgentConversation({}, actor())
    conversationIds.push(conversation.id)
    const first = await objectives.beginConversationObjective(conversation.id, actor())
    expect(first.agentConfigurationHash).toBe(conversation.agentConfigurationHash)

    await copyService.saveAgentCopyVersion(
      {
        scope: 'agent',
        expectedCurrentVersionId: null,
        content: { identity: { roleName: '下一个需求的助手' } },
      },
      actor(),
    )
    // The Objective in progress keeps the configuration it began with.
    const inProgress = await objectives.resolveTurnConfiguration({
      conversationId: conversation.id,
      text: '把题目数改成四道',
    })
    expect(inProgress.configurationHash).toBe(first.agentConfigurationHash)

    await sql`
      update agent_conversation_objectives
      set status = 'completed', outcome_type = 'guidance', resolved_at = now()
      where id = ${first.id}
    `
    const nextTurn = await objectives.resolveTurnConfiguration({
      conversationId: conversation.id,
      text: '再生成一份方案',
    })
    expect(nextTurn.configuration.profile.roleName).toBe('下一个需求的助手')
    const second = await objectives.beginConversationObjective(conversation.id, actor())
    expect(second.agentConfigurationHash).toBe(nextTurn.configurationHash)
    expect(roleNameOf(second.agentConfiguration)).toBe('下一个需求的助手')

    const [kept] = await sql<Array<{ hash: string }>>`
      select agent_configuration_hash as hash from agent_conversation_objectives
      where id = ${first.id}
    `
    expect(kept?.hash).toBe(conversation.agentConfigurationHash)
  })

  it('rejects a stale save instead of overwriting another editor', async () => {
    const first = await copyService.saveAgentCopyVersion(
      { scope: 'agent', expectedCurrentVersionId: null, content: { identity: { roleName: 'A' } } },
      actor('editor'),
    )
    await expect(
      copyService.saveAgentCopyVersion(
        {
          scope: 'agent',
          expectedCurrentVersionId: null,
          content: { identity: { roleName: 'B' } },
        },
        actor('publisher'),
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    const second = await copyService.saveAgentCopyVersion(
      {
        scope: 'agent',
        expectedCurrentVersionId: first.id,
        content: { identity: { roleName: 'B' } },
      },
      actor('publisher'),
    )
    expect(second.version).toBe(2)
  })

  it('rejects invalid copy with field errors and keeps the current version', async () => {
    await expect(
      copyService.saveAgentCopyVersion(
        {
          scope: 'agent',
          expectedCurrentVersionId: null,
          content: { identity: { roleName: ' ', mood: '热情' } },
        },
        actor(),
      ),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      fieldErrors: {
        'identity.roleName': [expect.any(String)],
        'identity.mood': [expect.any(String)],
      },
    })
    const [pointer] = await sql`select 1 from agent_copy_scopes where scope = 'agent'`
    expect(pointer).toBeUndefined()
  })

  it('restores a historical version as a new version and keeps the history', async () => {
    const first = await copyService.saveAgentCopyVersion(
      { scope: 'agent', expectedCurrentVersionId: null, content: { identity: { roleName: '一' } } },
      actor(),
    )
    const second = await copyService.saveAgentCopyVersion(
      {
        scope: 'agent',
        expectedCurrentVersionId: first.id,
        content: { identity: { roleName: '二' } },
      },
      actor(),
    )
    const restored = await copyService.restoreAgentCopyVersion(
      { scope: 'agent', versionId: first.id, expectedCurrentVersionId: second.id },
      actor('editor'),
    )
    expect(restored.version).toBe(3)

    const history = await copyService.listAgentCopyHistory({ scope: 'agent', page: 1 }, actor())
    expect(history.total).toBe(3)
    expect(history.items.map((item) => [item.version, item.content])).toEqual([
      [3, { identity: { roleName: '一' } }],
      [2, { identity: { roleName: '二' } }],
      [1, { identity: { roleName: '一' } }],
    ])
    expect(history.items[0]?.changedPaths).toEqual(['identity.roleName'])
  })

  it('records an audit entry with versions, hashes and changed fields', async () => {
    const saved = await copyService.saveAgentCopyVersion(
      {
        scope: 'agent',
        expectedCurrentVersionId: null,
        content: { identity: { businessGoal: '整理原创内容要求。' } },
      },
      actor('editor'),
    )
    const [audit] = await sql<Array<{ action: string; metadata: Record<string, unknown> }>>`
      select action, metadata from audit_logs
      where target_type = 'agent_copy_scope' and metadata->>'toVersionId' = ${saved.id}
    `
    expect(audit).toMatchObject({
      action: 'agent_copy.saved',
      metadata: {
        scope: 'agent',
        fromVersionId: null,
        toVersion: 1,
        toContentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        changedPaths: ['identity.businessGoal'],
      },
    })
  })

  it('refuses an unchanged save and an unknown scope', async () => {
    const first = await copyService.saveAgentCopyVersion(
      { scope: 'agent', expectedCurrentVersionId: null, content: { identity: { roleName: '同' } } },
      actor(),
    )
    await expect(
      copyService.saveAgentCopyVersion(
        {
          scope: 'agent',
          expectedCurrentVersionId: first.id,
          content: { identity: { roleName: '同' } },
        },
        actor(),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED', message: '没有需要保存的修改' })
    await expect(
      copyService.saveAgentCopyVersion(
        { scope: 'recipe:sales-script.v1', expectedCurrentVersionId: null, content: {} },
        actor(),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })

  it('applies saved prompt templates to new Conversations and their compiled prompts', async () => {
    const { compileAgentTurnPrompt } = await import(
      '@/modules/content/generation/agent-turn-prompt'
    )
    const executionKey = 'execution.recipe.vocabulary-training.generate'
    const routeTemplate = '集成测试路由模板：{{message}}'
    const executionTemplate = '集成测试执行模板：{{scheme}} {{word}} {{purpose}}'
    await copyService.saveAgentCopyVersion(
      {
        scope: 'agent',
        expectedCurrentVersionId: null,
        content: { prompts: { 'interaction.intent.route': { taskPromptTemplate: routeTemplate } } },
      },
      actor('editor'),
    )
    await copyService.saveAgentCopyVersion(
      {
        scope: 'recipe:vocabulary-training.v1',
        expectedCurrentVersionId: null,
        content: { prompts: { [executionKey]: { taskPromptTemplate: executionTemplate } } },
      },
      actor('editor'),
    )

    const conversation = await schemeAgent.createSchemeAgentConversation({}, actor())
    conversationIds.push(conversation.id)
    expect(conversation.agentConfiguration.promptOperations[executionKey]?.taskPromptTemplate).toBe(
      executionTemplate,
    )
    const compiled = compileAgentTurnPrompt({
      configuration: conversation.agentConfiguration,
      configurationHash: conversation.agentConfigurationHash,
      confirmedFacts: {},
      suggestions: [],
      recentMessages: [],
      userMessage: '生成内容',
    })
    expect(compiled.system).toContain('集成测试路由模板："生成内容"')
  })

  it('rejects templates that reference undeclared variables', async () => {
    await expect(
      copyService.saveAgentCopyVersion(
        {
          scope: 'recipe:vocabulary-training.v1',
          expectedCurrentVersionId: null,
          content: {
            prompts: {
              'execution.recipe.vocabulary-training.generate': {
                taskPromptTemplate: '{{scheme}} {{learnerEmail}}',
              },
            },
          },
        },
        actor(),
      ),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      fieldErrors: {
        'prompts.execution.recipe.vocabulary-training.generate.taskPromptTemplate': [
          expect.stringContaining('learnerEmail'),
        ],
      },
    })
  })

  it('applies clarification copy and narrowed ranges to new Conversations', async () => {
    const conversationFacts = await import('@/modules/content/generation/conversation-fact-service')
    const agentFacts = await import('@/modules/content/generation/agent-facts')
    const objectives = await import('@/modules/agent/conversation-objective-service')
    await copyService.saveAgentCopyVersion(
      {
        scope: 'recipe:vocabulary-training.v1',
        expectedCurrentVersionId: null,
        content: {
          facts: {
            learningGoal: { displayName: '能力目标' },
            readingLength: { range: { min: 80, max: 200 } },
            difficulty: { candidates: { C1: { enabled: false } } },
          },
          requirementGroups: { targetScope: { prompt: '要生成哪些单词？' } },
        },
      },
      actor('editor'),
    )
    const workbench = await copyService.getAgentCopyWorkbench(actor())
    const recipe = workbench.scopes.find((scope) => scope.scope === 'recipe:vocabulary-training.v1')
    expect(recipe?.effective).toMatchObject({
      facts: {
        learningGoal: { displayName: '能力目标' },
        readingLength: { range: { min: 80, max: 200 } },
        difficulty: { candidates: { C1: { enabled: false }, B1: { enabled: true } } },
      },
    })
    // Requirement group copy is no longer editable; a saved section is ignored without an issue.
    expect(recipe?.effective).not.toHaveProperty('requirementGroups')
    expect(recipe?.issues).toEqual([])

    const conversation = await schemeAgent.createSchemeAgentConversation({}, actor())
    conversationIds.push(conversation.id)
    const strategy = conversation.agentConfiguration.recipes[0]?.strategy
    expect(
      strategy?.requirementGroups.find((group) => group.groupId === 'targetScope'),
    ).not.toHaveProperty('prompt')
    expect(strategy?.factDefinitions.find((fact) => fact.factId === 'learningGoal')).toMatchObject({
      displayName: '能力目标',
    })
    expect(
      strategy?.factDefinitions.find((fact) => fact.factId === 'difficulty')?.validation,
    ).toEqual({ type: 'enum', values: ['B1', 'B2'] })

    const objective = await objectives.beginConversationObjective(conversation.id, actor())
    await objectives.bindConversationObjective(
      {
        objectiveId: objective.id,
        intentKey: 'content.generate',
        recipeKey: 'vocabulary-training.v1',
        status: 'clarifying',
      },
      actor(),
    )
    const message = await agentFacts.appendAgentMessage(
      {
        conversationId: conversation.id,
        objectiveId: objective.id,
        idempotencyKey: 'agent-copy-range',
        role: 'user',
        kind: 'text',
        content: '阅读 50 到 400 词',
      },
      actor(),
    )
    await expect(
      conversationFacts.recordConversationFact(
        {
          conversationId: conversation.id,
          objectiveId: objective.id,
          factId: 'readingLength',
          state: 'confirmed',
          value: { min: 50, max: 400 },
          sourceMessageId: message.id,
        },
        actor(),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    await sql`delete from agent_messages where conversation_id = ${conversation.id}`
    await sql`delete from agent_conversation_objectives where conversation_id = ${conversation.id}`
  })

  it('ignores retired audio copy and omits it from new configurations', async () => {
    await copyService.saveAgentCopyVersion(
      {
        scope: 'recipe:vocabulary-training.v1',
        expectedCurrentVersionId: null,
        content: {
          facts: { learningGoal: { displayName: '能力目标' } },
          parameters: { tts: { requiredSlots: [], autoGenerateByDefault: true } },
        },
      },
      actor('editor'),
    )
    const conversation = await schemeAgent.createSchemeAgentConversation({}, actor())
    conversationIds.push(conversation.id)
    expect(conversation.agentConfiguration.recipes[0]?.configuration).not.toHaveProperty('tts')
  })
})
