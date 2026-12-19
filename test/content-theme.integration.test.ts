import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const database = process.env.CONTEXTA_DATABASE_NAME
if (database !== 'contexta_test') throw new Error('Theme integration tests require contexta_test')
const namespace = `theme_${randomUUID().replaceAll('-', '')}`
function connection(role: string, password: string) {
  const url = new URL(process.env.DATABASE_URL ?? '')
  url.username = role
  url.password = password
  return url.toString()
}
const migrator = postgres(
  connection(
    process.env.CONTEXTA_MIGRATOR_ROLE ?? '',
    process.env.CONTEXTA_MIGRATOR_PASSWORD ?? '',
  ),
  { max: 1, prepare: false, onnotice: () => {} },
)
const app = postgres(process.env.DATABASE_URL ?? '', {
  max: 3,
  onnotice: () => {},
  prepare: false,
  connection: { search_path: namespace },
})
process.env.CONTENT_GENERATION_MOCK = 'true'
process.env.BETTER_AUTH_SECRET ??= 'theme-tests-secret-at-least-32-characters'
const actor = { adminUserId: randomUUID(), role: 'admin' as const, requestId: 'theme-integration' }
let service: typeof import('@/modules/content/theme-service')
let temporary = ''
let sourceId = ''
let themeId = ''
let scopeId = ''

beforeAll(async () => {
  // A private schema exercises the final baseline without altering the shared test/public schema.
  await migrator.unsafe(`create schema "${namespace}"`)
  temporary = await mkdtemp(join(tmpdir(), 'contexta-theme-baseline-'))
  await mkdir(join(temporary, 'meta'))
  await writeFile(
    join(temporary, 'meta/_journal.json'),
    await readFile('drizzle/meta/_journal.json'),
  )
  for (const file of (await readdir('drizzle')).filter((file) => file.endsWith('.sql'))) {
    const original = await readFile(join('drizzle', file), 'utf8')
    const scoped = original
      .replaceAll('"public"', `"${namespace}"`)
      .replaceAll('public.', `${namespace}.`)
    await writeFile(join(temporary, file), scoped)
  }
  await migrator.unsafe(`set search_path = "${namespace}"`)
  await migrate(drizzle(migrator), { migrationsFolder: temporary, migrationsSchema: namespace })
  await migrate(drizzle(migrator), { migrationsFolder: temporary, migrationsSchema: namespace })
  const appRole = process.env.CONTEXTA_APP_ROLE ?? ''
  await migrator.unsafe(`grant usage on schema "${namespace}" to "${appRole}"`)
  await migrator.unsafe(
    `grant select, insert, update, delete on all tables in schema "${namespace}" to "${appRole}"`,
  )
  await migrator.unsafe(
    `grant usage, select on all sequences in schema "${namespace}" to "${appRole}"`,
  )
  await app`insert into admin_users(id, name, email, email_verified, role)
    values (${actor.adminUserId}, 'Theme test', ${`${actor.adminUserId}@theme.test`}, true, 'admin')`
  // Ensure normal service code uses this schema-scoped application-role connection.
  ;(globalThis as { contextaSql?: typeof app }).contextaSql = app
  service = await import('@/modules/content/theme-service')
}, 60_000)

afterAll(async () => {
  await app.end()
  delete (globalThis as { contextaSql?: typeof app }).contextaSql
  if (temporary) await rm(temporary, { recursive: true, force: true })
  await migrator.unsafe(`drop schema if exists "${namespace}" cascade`)
  await migrator.end()
})

describe('source-owned content themes', () => {
  it('boots the domain baselines plus later migrations and repeated migration is a no-op', async () => {
    const [journal] = await migrator<{ count: number }[]>`
      select count(*)::int as count from __drizzle_migrations`
    expect(journal?.count).toBe(readMigrationFiles({ migrationsFolder: 'drizzle' }).length)
    const columns = await app<{ column_name: string }[]>`
      select column_name from information_schema.columns
      where table_schema=${namespace} and table_name='words'`
    expect(columns.map((row) => row.column_name)).not.toContain('source_id')
  })

  it('reuses the operator-created original source without creating a second source', async () => {
    const [registered] = await app`insert into content_sources(
      name,kind,license_note,created_by_admin_user_id
    ) values('Agent原创内容','manual','运营已确认的原创内容来源',${actor.adminUserId}) returning id`
    const { db } = await import('@/db/client')
    const first = await db.transaction((tx) => service.ensureOriginalContentSource(actor, tx))
    const second = await db.transaction((tx) => service.ensureOriginalContentSource(actor, tx))
    sourceId = first.id
    expect(first.id).toBe(registered?.id)
    expect(second.id).toBe(first.id)
    expect(first.name).toBe('Agent原创内容')
    expect(await app`select id from content_sources`).toHaveLength(1)
  })

  it('creates a theme and first scope atomically, normalizing names for duplicate detection', async () => {
    const theme = await service.createContentTheme(
      {
        name: '  Life Abroad  ',
        scenes: ['租房', '课程沟通', '租房'],
      },
      actor,
    )
    themeId = theme.id
    scopeId = theme.scope.id
    expect(theme.scope.scenes).toEqual(['租房', '课程沟通'])
    await expect(
      service.createContentTheme(
        {
          name: 'ＬＩＦＥ   ABROAD',
          scenes: ['校园'],
        },
        actor,
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    expect((await service.listContentThemes({}, actor)).map((theme) => theme.id)).toEqual([themeId])
  })

  it('appends a new scope and rejects a stale write without changing the previous scope', async () => {
    const next = await service.appendContentThemeScope(
      themeId,
      scopeId,
      {
        scenes: ['租房', '课程沟通', '就医'],
      },
      actor,
    )
    expect(next.revisionNumber).toBe(2)
    expect((await service.getContentTheme(themeId, actor))?.scope.id).toBe(next.id)
    const [old] = await app`select scenes from content_theme_scope_revisions where id=${scopeId}`
    expect(old?.scenes).toEqual(['租房', '课程沟通'])
    await expect(
      service.appendContentThemeScope(
        themeId,
        scopeId,
        {
          scenes: ['租房', '课程沟通', '新场景'],
        },
        actor,
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
  })

  it('serializes concurrent scope appends and keeps exact historic identities', async () => {
    const current = await service.getContentTheme(themeId, actor)
    if (!current) throw new Error('Expected theme')
    const results = await Promise.allSettled(
      [1, 2].map((i) =>
        service.appendContentThemeScope(
          themeId,
          current.scope.id,
          { scenes: [...current.scope.scenes, `场景${i}`] },
          actor,
        ),
      ),
    )
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
  })

  it('rejects direct updates and deletes to frozen scopes', async () => {
    await expect(
      app`update content_theme_scope_revisions set scenes='["覆盖"]' where id=${scopeId}`,
    ).rejects.toMatchObject({ code: '55000' })
    await expect(
      app`delete from content_theme_scope_revisions where id=${scopeId}`,
    ).rejects.toMatchObject({ code: '55000' })
  })

  it('checks composite scope ownership and permits source-free unique Words', async () => {
    const other = await service.createContentTheme({ name: '数据与趋势', scenes: ['图表'] }, actor)
    const [word] = await app`insert into words(lemma, normalized_lemma, created_by_admin_user_id)
      values ('abandon', 'abandon', ${actor.adminUserId}) returning id`
    await expect(app`insert into words(lemma, normalized_lemma, created_by_admin_user_id)
      values ('Abandon', 'abandon', ${actor.adminUserId})`).rejects.toMatchObject({ code: '23505' })
    const [purpose] = await app`insert into learning_purposes(code,name,normalized_name)
      values ('purpose-theme-test','雅思','雅思') returning id`
    if (!word || !purpose) throw new Error('Missing fixture')
    await expect(app`insert into word_revisions(
      word_id,purpose_id,theme_id,theme_scope_revision_id,revision_number,created_by_admin_user_id
    ) values (${word.id},${purpose.id},${themeId},${other.scope.id},1,${actor.adminUserId})`).rejects.toMatchObject(
      { code: '23503', constraint_name: 'word_revisions_theme_scope_fk' },
    )
    await app`insert into word_revisions(
      word_id,purpose_id,theme_id,theme_scope_revision_id,revision_number,created_by_admin_user_id
    ) values (${word.id},${purpose.id},${themeId},${scopeId},1,${actor.adminUserId})`
  })

  it('confirms ownership atomically, generates separate theme content and reuses only exact scope', async () => {
    const { createSchemeAgentConversation } = await import(
      '@/modules/content/generation/scheme-agent-service'
    )
    const objectives = await import('@/modules/agent/conversation-objective-service')
    const facts = await import('@/modules/content/generation/conversation-fact-service')
    const messages = await import('@/modules/content/generation/agent-facts')
    const approvals = await import('@/modules/content/generation/approved-scheme-service')
    const { resolveExplicitSchemeTurnModel } = await import(
      '@/modules/content/generation/scheme-turn-model-service'
    )
    const { testConfirmedFacts, testPurposeFacts } = await import('./fixtures/scheme-facts')
    const { stableGenerationHash } = await import('@/modules/content/generation/stable-hash')
    const { resolveLearningPurpose } = await import(
      '@/modules/content/generation/learning-purpose-resolver'
    )
    const { processNextContentGenerationJob } = await import(
      '@/modules/content/generation/processor'
    )
    const { MockAgentContentGenerationProvider } = await import(
      '@/modules/content/generation/mock-agent-provider'
    )
    const content = await import('@/modules/content/service')
    const books = await import('@/modules/content/generation/wordbook-service')
    const { loadReviewReadiness } = await import('@/modules/content/review-readiness')
    const { getWordbookPublishPlan } = await import('@/modules/content/release/wordbook-publishing')
    const providerId = randomUUID(),
      modelId = randomUUID()
    await app`insert into generation_provider_versions(id,code,version,status,display_name,protocol,base_url,allowed_environments,capabilities,encrypted_api_key,api_key_hint,validation_status,created_by_admin_user_id)
      values(${providerId},'mock',1,'active','Theme mock','mock','https://invalid.test',${JSON.stringify(['local', 'test', 'staging'])}::jsonb,${JSON.stringify({ structuredOutput: true, toolCalling: true, streaming: true, cacheTokenCategories: false, operations: ['scheme_chat', 'content_generation'] })}::jsonb,'mock','mock','passed',${actor.adminUserId})`
    await app`insert into generation_model_versions(id,provider_code,model_code,version,status,provider_version_id,supplier_model_id,display_name,context_window_tokens,max_output_tokens,capabilities,allowed_operations,allowed_environments,validation_status,created_by_admin_user_id)
      values(${modelId},'mock','mock',1,'active',${providerId},'mock','Theme mock',100000,20000,${JSON.stringify({ structuredOutput: true, toolCalling: true, streaming: true, cacheReadTokens: false, cacheWriteTokens: false })}::jsonb,${JSON.stringify(['scheme_chat', 'content_generation'])}::jsonb,${JSON.stringify(['local', 'test', 'staging'])}::jsonb,'passed',${actor.adminUserId})`
    const purposeName = '日常词汇',
      purposeCode = resolveLearningPurpose(purposeName).code
    async function proposal(
      name: string,
      scenes: string[],
      targetBook?: { id: string; name: string },
    ) {
      const conversation = await createSchemeAgentConversation({}, actor)
      const objective = await objectives.beginConversationObjective(conversation.id, actor)
      await objectives.bindConversationObjective(
        {
          objectiveId: objective.id,
          intentKey: 'content.generate',
          recipeKey: 'vocabulary-training.v1',
          status: 'clarifying',
        },
        actor,
      )
      const selection = await (
        await resolveExplicitSchemeTurnModel({
          modelVersionId: modelId,
          conversationId: conversation.id,
          text: '生成原创内容',
          environment: 'test',
        })
      ).selection
      const message = await messages.appendAgentMessage(
        {
          conversationId: conversation.id,
          objectiveId: objective.id,
          idempotencyKey: randomUUID(),
          role: 'user',
          kind: 'text',
          content: '生成原创内容',
          modelSelection: selection,
          modelSelectionHash: stableGenerationHash(selection),
        },
        actor,
      )
      const purpose = testPurposeFacts(purposeName, {
        targetWords: [
          {
            entityType: 'content_word',
            displayValue: 'themelexeme',
            normalizedValue: 'themelexeme',
          },
        ],
        learningScenes: scenes,
        wordbookName: name,
        wordbookTitleEn: 'Theme Book',
      })
      if (targetBook) {
        delete (purpose as Record<string, unknown>).wordbookName
        delete (purpose as Record<string, unknown>).wordbookTitleEn
        Object.assign(purpose, {
          targetWordbook: {
            entityType: 'wordbook',
            entityId: targetBook.id,
            displayValue: targetBook.name,
          },
        })
      }
      const input = testConfirmedFacts([{ name: purposeName, facts: purpose }], {
        readingLength: { min: 100, max: 200 },
      })
      const { purposes: _purposes, ...shared } = input
      for (const [factId, value] of Object.entries(shared))
        await facts.recordConversationFact(
          {
            conversationId: conversation.id,
            objectiveId: objective.id,
            factId,
            state: 'confirmed',
            value,
            sourceMessageId: message.id,
          },
          actor,
        )
      for (const [factId, value] of Object.entries(purpose))
        await facts.recordConversationFact(
          {
            conversationId: conversation.id,
            objectiveId: objective.id,
            factId,
            purpose: purposeName,
            state: 'confirmed',
            value,
            sourceMessageId: message.id,
          },
          actor,
        )
      return approvals.createApprovedGenerationSchemeProposal(
        {
          conversationId: conversation.id,
          objectiveId: objective.id,
          title: name,
          idempotencyKey: randomUUID(),
        },
        actor,
      )
    }
    async function approve(candidate: Awaited<ReturnType<typeof proposal>>) {
      const { approvedSchemeProposalBodySchema } = await import(
        '@/modules/content/generation/approved-scheme-contracts'
      )
      const body = approvedSchemeProposalBodySchema.parse(candidate.body),
        plan = body.purposePlans[0]
      if (!plan?.theme) throw new Error('Missing proposed theme')
      return approvals.approveGenerationSchemeProposal(
        {
          proposalId: candidate.id,
          expectedContentHash: candidate.contentHash,
          expectedTargetVersion: candidate.expectedTargetVersion,
          title: body.title,
          purposes: [
            {
              purposeCode,
              createPurpose: plan.purposeIsNew,
              name: plan.suggestedName,
              titleEn: plan.suggestedTitleEn,
              description: '原创场景词汇。',
              existingWordbookId: plan.existingWordbook?.wordbookId,
              theme:
                plan.theme.mode === 'new'
                  ? { mode: 'new', name: plan.theme.name }
                  : {
                      mode: 'existing',
                      themeId: plan.theme.themeId,
                      expectedScopeRevisionId: plan.theme.themeScopeRevisionId,
                    },
              selection: { mode: 'explicit_words', lemmas: ['themelexeme'] },
              regenerateWordIds: [],
            },
          ],
          automaticTts: { enabled: false },
        },
        actor,
      )
    }
    const first = await proposal('留学生活测试', ['租房', '课程沟通'])
    expect(await app`select id from words where normalized_lemma='themelexeme'`).toHaveLength(0)
    expect(await app`select id from content_themes where name='留学生活测试'`).toHaveLength(0)
    await approve(first)
    await expect(approve(first)).rejects.toMatchObject({ code: 'CONFLICT' })
    const [firstGroup] =
      await app`select g.*,b.name from generation_batch_purposes g join wordbooks b on b.id=g.wordbook_id order by g.created_at desc limit 1`
    if (!firstGroup) throw new Error('Missing group')
    const [run] = await app`select id from generation_runs where batch_purpose_id=${firstGroup.id}`
    if (!run) throw new Error('Missing Run')
    expect(
      await app`select r.id from word_revisions r join words w on w.id=r.word_id where w.normalized_lemma='themelexeme'`,
    ).toHaveLength(0)
    // A task establishes the selected purpose even without a revision or active membership.
    await app`update wordbook_words set archived_at=now() where wordbook_id=${firstGroup.wordbook_id}`
    try {
      const taskOnly = await content.listWords(
        { query: 'themelexeme', purposeId: firstGroup.purpose_id },
        actor,
      )
      expect(taskOnly.total).toBe(1)
      expect(taskOnly.items[0]?.purposes).toEqual([])
      const otherPurpose = await content.listWords(
        { query: 'themelexeme', purposeId: randomUUID() },
        actor,
      )
      expect(otherPurpose.total).toBe(0)
    } finally {
      await app`update wordbook_words set archived_at=null where wordbook_id=${firstGroup.wordbook_id}`
    }
    const [frozenBefore] =
      await app`select input_hash,input_snapshot from generation_runs where id=${run.id}`
    const firstTheme = await service.getContentTheme(firstGroup.theme_id, actor)
    if (!firstTheme) throw new Error('Missing first theme')
    const pendingLegacyProposal = await proposal('历史提案', ['租房', '课程沟通'], {
      id: firstGroup.wordbook_id,
      name: firstGroup.name,
    })
    const legacyProposalBody = structuredClone(pendingLegacyProposal.body) as {
      purposePlans: Array<{ theme?: unknown }>
    }
    for (const plan of legacyProposalBody.purposePlans) delete plan.theme
    const legacyProposalHash = stableGenerationHash(legacyProposalBody)
    await app`update agent_proposals set body=${JSON.stringify(legacyProposalBody)}::jsonb,
      content_hash=${legacyProposalHash} where id=${pendingLegacyProposal.id}`
    await expect(
      approve({ ...pendingLegacyProposal, contentHash: legacyProposalHash }),
    ).rejects.toThrow('历史方案未确认内容主题')
    expect(
      (await app`select body,status from agent_proposals where id=${pendingLegacyProposal.id}`)[0],
    ).toMatchObject({ body: legacyProposalBody, status: 'pending' })
    await service.appendContentThemeScope(
      firstTheme.id,
      firstTheme.scope.id,
      { scenes: [...firstTheme.scope.scenes, '就医'] },
      actor,
    )
    const processed = await processNextContentGenerationJob({
      workerId: 'theme-worker',
      generationRunId: run.id,
      now: new Date(Date.now() + 5000),
      provider: new MockAgentContentGenerationProvider(),
    })
    expect(
      processed.status,
      JSON.stringify(processed) +
        JSON.stringify(await app`select last_error from generation_runs where id=${run.id}`),
    ).toBe('succeeded')
    const [revision] = await app`select * from word_revisions where generation_run_id=${run.id}`
    if (!revision) throw new Error('Missing generated revision')
    expect(revision.theme_id).toBe(firstGroup.theme_id)
    expect(revision.theme_scope_revision_id).toBe(firstGroup.theme_scope_revision_id)
    expect(revision.creation_method).toBe('agent')
    // Generation grades the saved draft against its exact content (ADR 0092).
    const { QUALITY_RULESET_VERSION } = await import('@/modules/content/quality/contracts')
    const [generatedReport] =
      await app`select content_hash, ruleset_version from content_quality_reports where word_revision_id=${revision.id}`
    expect(generatedReport?.content_hash).toBe(revision.content_hash)
    expect(generatedReport?.ruleset_version).toBe(QUALITY_RULESET_VERSION)
    const [frozenAfter] =
      await app`select input_hash,input_snapshot from generation_runs where id=${run.id}`
    expect(frozenAfter).toEqual(frozenBefore)

    await content.submitWordRevision(revision.id, undefined, actor)
    await content.approveWordRevision(revision.id, actor)
    const second = await proposal('数据与趋势测试', ['图表', '数据比较'])
    await approve(second)
    const groups =
      await app`select g.*,b.name from generation_batch_purposes g join wordbooks b on b.id=g.wordbook_id order by g.created_at`
    const secondGroup = groups.find((group) => group.name === '数据与趋势测试')
    if (!secondGroup) throw new Error('Missing second group')
    expect(secondGroup.theme_id).not.toBe(firstGroup.theme_id)
    const [secondRun] =
      await app`select id from generation_runs where batch_purpose_id=${secondGroup.id}`
    if (!secondRun) throw new Error('Other-theme approved content was incorrectly reused')
    const revisionContent = await import('@/modules/content/revision-content-service')
    const generated = await revisionContent.loadRevisionContentPackage(revision.id)
    if (!generated) throw new Error('Missing content modules')
    await expect(
      revisionContent.createManualWordRevision(
        revision.word_id,
        {
          sourceId,
          purposeId: secondGroup.purpose_id,
          themeId: secondGroup.theme_id,
          modules: generated.packageValue.modules,
        },
        actor,
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(
      await app`select id from word_revisions where theme_id=${secondGroup.theme_id}`,
    ).toHaveLength(0)

    const duplicate = await proposal('同范围进行中', ['图表', '数据比较'], {
      id: secondGroup.wordbook_id,
      name: secondGroup.name,
    })
    const schemeCountBefore = (await app`select id from approved_generation_schemes`).length
    await expect(approve(duplicate)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect((await app`select id from approved_generation_schemes`).length).toBe(schemeCountBefore)
    const batchOperations = await import('@/modules/content/generation/batch-service')
    const repository = await import('@/modules/content/generation/repository')
    await batchOperations.cancelGenerationRunByOperator(secondRun.id, actor)
    expect(
      await repository.claimNextGenerationJob(
        'cancelled-must-stay-stopped',
        new Date(Date.now() + 999999),
        1,
        secondRun.id,
      ),
    ).toBeNull()
    const retryRequest = { sourceRunId: secondRun.id, idempotencyKey: randomUUID() }
    // Model a pre-theme frozen Run. Fixture changes are confined to this private test schema.
    const [legacyRow] =
      await app`select input_snapshot from generation_runs where id=${secondRun.id}`
    // A real pre-theme Run is a v1 snapshot that froze the source and no theme (ADR 0113).
    const legacyInput = structuredClone(legacyRow?.input_snapshot)
    delete legacyInput.scheme.theme
    legacyInput.schemaVersion = 'generation-input.v1'
    legacyInput.source = {
      sourceId,
      kind: 'manual',
      name: 'Agent原创内容',
      licenseNote: '运营已确认的原创内容来源',
      usageBasis: '运营已确认的原创内容来源',
    }
    // It was itself a regeneration with a note; a plain retry must keep that note (review 1).
    legacyInput.operatorNote = {
      text: '例句换成更口语化的说法',
      hash: stableGenerationHash('例句换成更口语化的说法'),
    }
    const { createdAt: _legacyCreatedAt, inputHash: _legacyHash, ...legacyBody } = legacyInput
    legacyInput.inputHash = stableGenerationHash(legacyBody)
    await app`update generation_runs set input_snapshot=${JSON.stringify(legacyInput)}::jsonb,
      input_schema_version='generation-input.v1',
      input_hash=${legacyInput.inputHash} where id=${secondRun.id}`
    // Scene labels or an assigned execution group alone do not authorize legacy ownership.
    await expect(
      batchOperations.retryGenerationRunByOperator(retryRequest, actor),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    const [migrationAudit] = await app`insert into audit_logs(
      actor_admin_user_id,action,target_type,target_id,request_id,metadata
    ) values(${actor.adminUserId},'generation_batch_purpose.ownership_migrated',
      'generation_batch_purpose',${secondGroup.id},'legacy-fixture-migration',${JSON.stringify({
        migration: 'legacy-fixture-migration',
        approvedSchemeId: legacyInput.scheme.approvedGenerationSchemeId,
        purposeId: secondGroup.purpose_id,
        wordbookId: secondGroup.wordbook_id,
        sourceId,
        after: {
          themeId: secondGroup.theme_id,
          themeScopeRevisionId: secondGroup.theme_scope_revision_id,
        },
      })}::jsonb) returning id`
    await service.setContentThemeArchived(secondGroup.theme_id, true, actor)
    const retry = await batchOperations.retryGenerationRunByOperator(retryRequest, actor)
    const repeatedRetry = await batchOperations.retryGenerationRunByOperator(retryRequest, actor)
    expect(repeatedRetry.runId).toBe(retry.runId)
    const [retryRow] = await app`select input_snapshot from generation_runs where id=${retry.runId}`
    expect(retryRow?.input_snapshot.scheme.theme.themeId).toBe(secondGroup.theme_id)
    expect(retryRow?.input_snapshot.scheme.theme.themeScopeRevisionId).toBe(
      secondGroup.theme_scope_revision_id,
    )
    expect(retryRow?.input_snapshot.retryOf.sourceInputHash).toBe(legacyInput.inputHash)
    // Retrying a v1 Run keeps its frozen scheme but runs as a source-free v2 input.
    expect(retryRow?.input_snapshot.schemaVersion).toBe('generation-input.v2')
    expect(retryRow?.input_snapshot).not.toHaveProperty('source')
    expect(retryRow?.input_snapshot.scheme.theme).not.toHaveProperty('sourceId')
    expect(retryRow?.input_snapshot.promptTemplates.task).not.toContain('合法来源')
    expect(retryRow?.input_snapshot.promptTemplates.task).not.toContain('Agent原创内容')
    expect(retryRow?.input_snapshot.operatorNote?.text).toBe('例句换成更口语化的说法')
    expect(retryRow?.input_snapshot.promptTemplates.task).toContain('例句换成更口语化的说法')
    expect(
      (await app`select input_snapshot from generation_runs where id=${secondRun.id}`)[0]
        ?.input_snapshot,
    ).toEqual(legacyInput)
    expect(
      (
        await app`select metadata from audit_logs where target_id=${retry.runId}
        and action='generation_run.operator_retried'`
      )[0]?.metadata.ownershipMappingAuditId,
    ).toBe(migrationAudit?.id)
    const abandoned = await repository.claimNextGenerationJob(
      'lost-worker',
      new Date(Date.now() + 5000),
      1,
      retry.runId,
    )
    if (!abandoned) throw new Error('Missing retry claim')
    // The next worker reclaims a stale lease while preserving frozen ownership.
    secondRun.id = retry.runId
    const pending = await books.getWordbookDetail(secondGroup.wordbook_id, {}, actor)
    expect(pending?.members[0]?.latestRevision).toBeNull()
    const { listWordGenerationProgress } = await import('@/modules/content/word-generation-query')
    const progress = await listWordGenerationProgress([revision.word_id], undefined, actor, {
      themeId: secondGroup.theme_id,
    })
    expect(progress[revision.word_id]?.[0]?.status).toBe('running')
    expect(
      (await content.listWords({ themeId: secondGroup.theme_id }, actor)).items[0]?.purposes,
    ).toEqual([])
    expect((await getWordbookPublishPlan(secondGroup.wordbook_id, actor)).publishWordIds).toEqual(
      [],
    )
    expect((await loadReviewReadiness([revision.id])).get(revision.id)?.ready).toBe(true)
    expect(
      (
        await processNextContentGenerationJob({
          workerId: 'restarted-worker',
          generationRunId: secondRun.id,
          now: new Date(Date.now() + 999999),
          provider: new MockAgentContentGenerationProvider(),
        })
      ).status,
    ).toBe('succeeded')
    expect((await loadReviewReadiness([revision.id])).get(revision.id)?.ready).toBe(true)
    expect((await getWordbookPublishPlan(firstGroup.wordbook_id, actor)).publishWordIds).toEqual([
      revision.word_id,
    ])
    const shared = await books.createWordbook(
      {
        name: '共享主题词本',
        titleEn: 'Shared theme',
        purposeId: firstGroup.purpose_id,
        themeId: firstGroup.theme_id,
        description: '',
      },
      actor,
    )
    await books.addWordbookMembers(shared.wordbookId, { wordIds: [revision.word_id] }, actor)
    expect(
      (await books.getWordbookDetail(shared.wordbookId, {}, actor))?.members[0]?.latestRevision?.id,
    ).toBe(revision.id)
    const third = await proposal('同主题复用测试', ['租房', '课程沟通'], {
      id: firstGroup.wordbook_id,
      name: firstGroup.name,
    })
    const purposesService = await import('@/modules/content/generation/learning-purpose-service')
    await service.setContentThemeArchived(firstGroup.theme_id, true, actor)
    await expect(approve(third)).rejects.toMatchObject({
      code: 'INVALID_STATE',
      message: '内容主题已归档',
    })
    await service.setContentThemeArchived(firstGroup.theme_id, false, actor)
    await purposesService.setLearningPurposeArchived(firstGroup.purpose_id, true, actor)
    await expect(approve(third)).rejects.toMatchObject({
      code: 'INVALID_STATE',
      message: '学习用途已归档',
    })
    await purposesService.setLearningPurposeArchived(firstGroup.purpose_id, false, actor)
    await approve(third)
    const [lastGroup] =
      await app`select g.* from generation_batch_purposes g order by g.created_at desc limit 1`
    if (!lastGroup) throw new Error('Missing reused group')
    expect(lastGroup.theme_id).toBe(firstGroup.theme_id)
    expect(
      await app`select id from generation_runs where batch_purpose_id=${lastGroup.id}`,
    ).toHaveLength(0)
    await expect(
      app`update generation_batch_purposes set theme_id=${secondGroup.theme_id},theme_scope_revision_id=${secondGroup.theme_scope_revision_id} where id=${firstGroup.id}`,
    ).rejects.toMatchObject({ code: '55000' })
    await expect(
      app`update wordbooks set theme_id=${secondGroup.theme_id} where id=${firstGroup.wordbook_id}`,
    ).rejects.toMatchObject({ code: '55000' })
    await expect(
      app`update word_revisions set theme_id=${secondGroup.theme_id},theme_scope_revision_id=${secondGroup.theme_scope_revision_id} where id=${revision.id}`,
    ).rejects.toMatchObject({ code: '55000' })
    // Manual content has explicit ownership and no synthetic Scheme, Run or Provider call.
    const manualTheme = await service.createContentTheme(
      { name: '人工原创', scenes: ['人工场景'] },
      actor,
    )
    const manualInput = {
      purposeId: firstGroup.purpose_id,
      themeId: manualTheme.id,
      modules: generated.packageValue.modules,
    }
    const bookInput = {
      purposeId: firstGroup.purpose_id,
      themeId: manualTheme.id,
      name: '归档测试',
      titleEn: 'Archive test',
    }
    await service.setContentThemeArchived(manualTheme.id, true, actor)
    await expect(
      revisionContent.createManualWordRevision(revision.word_id, manualInput, actor),
    ).rejects.toMatchObject({ code: 'INVALID_STATE', message: '内容主题已归档' })
    await expect(books.createWordbook(bookInput, actor)).rejects.toMatchObject({
      code: 'INVALID_STATE',
      message: '内容主题已归档',
    })
    await service.setContentThemeArchived(manualTheme.id, false, actor)
    await purposesService.setLearningPurposeArchived(firstGroup.purpose_id, true, actor)
    await expect(
      revisionContent.createManualWordRevision(revision.word_id, manualInput, actor),
    ).rejects.toMatchObject({ code: 'INVALID_STATE', message: '学习用途已归档' })
    await expect(books.createWordbook(bookInput, actor)).rejects.toMatchObject({
      code: 'INVALID_STATE',
      message: '学习用途已归档',
    })
    await purposesService.setLearningPurposeArchived(firstGroup.purpose_id, false, actor)
    const manual = await revisionContent.createManualWordRevision(
      revision.word_id,
      {
        sourceId,
        purposeId: firstGroup.purpose_id,
        themeId: manualTheme.id,
        modules: generated.packageValue.modules,
      },
      actor,
    )
    // Numbers restart in the new theme (ADR 0093), and manual drafts are graded on save.
    const [manualRow] =
      await app`select revision_number from word_revisions where id=${manual.revisionId}`
    expect(manualRow?.revision_number).toBe(1)
    const { loadRevisionQuality } = await import('@/modules/content/quality/report-service')
    expect((await loadRevisionQuality([manual.revisionId])).get(manual.revisionId)).toBeDefined()
    const manualRead = await (
      await import('@/modules/content/generation/admin-service')
    ).getAdminGeneratedContentForRevision(manual.revisionId, actor)
    expect(manualRead?.run).toBeNull()
    expect(manualRead?.contentCompatibility).toBe('current')
    const tts = await import('@/modules/content/tts/service')
    const ttsQuery = await import('@/modules/content/tts/admin-query')
    const manualAudioBefore = await ttsQuery.getRevisionTtsState(manual.revisionId, actor)
    expect(manualAudioBefore.configured).toBe(true)
    expect(manualAudioBefore.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ slotKey: 'card.reading', accent: 'american', status: 'missing' }),
      ]),
    )
    // Question contexts are optional: content that never took them up does not owe them.
    expect(manualAudioBefore.items.some((item) => item.slotKey === 'question.context')).toBe(false)

    const manualAudio = await tts.createManualTtsJob({ revisionIds: [manual.revisionId] }, actor)
    expect(manualAudio.created).toBe(true)
    const audioItems = await app`
      select word_id, word_revision_id, slot_key, slot_instance_key, accent, capability_snapshot
      from tts_job_items where tts_job_id=${manualAudio.jobId} order by slot_instance_key
    `
    expect(audioItems.find((item) => item.slot_key === 'word.pronunciation.us')).toMatchObject({
      word_id: revision.word_id,
      word_revision_id: null,
      accent: 'american',
    })
    const revisionAudioItems = audioItems.filter((item) => item.word_revision_id !== null)
    // Filling missing audio leaves optional question contexts alone.
    expect(revisionAudioItems.map((item) => item.slot_key)).toEqual(['card.reading'])
    expect(
      revisionAudioItems.every(
        (item) =>
          item.word_id === null &&
          item.word_revision_id === manual.revisionId &&
          item.accent === 'american',
      ),
    ).toBe(true)
    expect(audioItems[0]?.capability_snapshot.schemaVersion).toBe('recipe-tts-capability.v1')
    expect(
      (await ttsQuery.getRevisionTtsState(manual.revisionId, actor)).items.every(
        (item) => item.status === 'pending',
      ),
    ).toBe(true)

    const [audioAudit] = await app`
      select metadata from audit_logs
      where action='word_revision.tts_requested' and target_id=${manualAudio.jobId}
    `
    expect(audioAudit?.metadata).toMatchObject({
      revisionIds: [manual.revisionId],
      wordIds: [revision.word_id],
    })

    await app`update tts_job_items set status='failed' where tts_job_id=${manualAudio.jobId}`
    await app`update tts_jobs set status='failed' where id=${manualAudio.jobId}`
    const audioRetry = await tts.retryFailedTtsJobs([manualAudio.jobId], actor)
    expect(audioRetry.created).toBeGreaterThan(0)
    const retriedAudioItems = await app`
      select i.word_id, i.word_revision_id, i.slot_key, i.slot_instance_key, i.accent, i.capability_snapshot
      from tts_job_items i join tts_jobs j on j.id=i.tts_job_id
      where j.retry_of_tts_job_id=${manualAudio.jobId} order by i.slot_instance_key
    `
    expect(retriedAudioItems).toEqual(audioItems)
    await content.submitWordRevision(manual.revisionId, undefined, actor)
    await service.setContentThemeArchived(manualTheme.id, true, actor)
    await content.approveWordRevision(manual.revisionId, actor)
    await service.setContentThemeArchived(manualTheme.id, false, actor)
    const manualBook = await books.createWordbook(
      {
        name: '人工词本',
        titleEn: 'Manual Book',
        purposeId: firstGroup.purpose_id,
        themeId: manualTheme.id,
      },
      actor,
    )
    await service.setContentThemeArchived(manualTheme.id, true, actor)
    await purposesService.setLearningPurposeArchived(firstGroup.purpose_id, true, actor)
    await books.addWordbookMembers(manualBook.wordbookId, { wordIds: [revision.word_id] }, actor)
    const [pendingWord] =
      await app`insert into words(lemma,normalized_lemma,created_by_admin_user_id) values('pendingthemelexeme','pendingthemelexeme',${actor.adminUserId}) returning id`
    if (!pendingWord) throw new Error('Pending Word fixture not inserted')
    await books.addWordbookMembers(manualBook.wordbookId, { wordIds: [pendingWord.id] }, actor)
    const pendingOnly = await content.listWords(
      {
        query: 'pendingthemelexeme',
        themeId: manualTheme.id,
        purposeId: firstGroup.purpose_id,
      },
      actor,
    )
    expect(pendingOnly.items.map((word) => word.id)).toEqual([pendingWord.id])
    expect(
      (
        await content.listWords(
          { query: 'pendingthemelexeme', purposeId: firstGroup.purpose_id },
          actor,
        )
      ).items.map((word) => word.id),
    ).toEqual([pendingWord.id])
    const [pendingMembership] =
      await app`select id from wordbook_words where wordbook_id=${manualBook.wordbookId} and word_id=${pendingWord.id}`
    if (!pendingMembership) throw new Error('Pending membership fixture not inserted')
    await books.setWordbookMemberArchived(manualBook.wordbookId, pendingMembership.id, true, actor)

    // ADR 0096: the wordbook's purpose and theme own the learning priority frozen at activation.
    const learningPriority = await import('@/modules/content/learning-priority/service')
    const priorityScope = {
      wordId: revision.word_id,
      purposeId: firstGroup.purpose_id,
      themeId: manualTheme.id,
    }
    await learningPriority.setWordLearningPriority(
      { ...priorityScope, level: 'high', reasonZh: '主题核心词' },
      actor,
    )
    const publisher = await import('@/modules/content/release/wordbook-publishing')
    const published = await publisher.publishWordbook(
      {
        wordbookId: manualBook.wordbookId,
        expectedActiveReleaseId: null,
        expectedWordIds: [revision.word_id],
        idempotencyKey: randomUUID(),
      },
      actor,
    )
    const { createClientReleaseReader } = await import('@/modules/content/release/client-reader')
    const client = createClientReleaseReader()
    const frozen = await client.listActiveReleaseItems({ wordbookId: manualBook.wordbookId })
    expect(frozen.status).toBe('available')
    const [frozenItem] =
      await app`select snapshot_schema_version, content_snapshot from wordbook_release_items where release_id=${published.releaseId}`
    expect(frozenItem?.snapshot_schema_version).toBe('release-content-snapshot.v3')
    expect(frozenItem?.content_snapshot).toMatchObject({ learningPriority: 'high' })
    const [relatedModule] =
      await app`select payload from revision_content_modules where word_revision_id=${manual.revisionId} and module_type='related-vocabulary'`
    const moduleItems = [
      ...((relatedModule?.payload as { items?: Array<Record<string, unknown>> })?.items ?? []),
    ].sort((left, right) => Number(left.position) - Number(right.position))
    expect(frozenItem?.content_snapshot.relatedVocabulary).toEqual(
      moduleItems.map((item) => ({
        term: item.term,
        relation: item.relation,
        noteZh: item.noteZh,
      })),
    )
    await learningPriority.setWordLearningPriority(
      { ...priorityScope, level: 'low', reasonZh: '改为低' },
      actor,
    )
    const [stillFrozen] =
      await app`select content_snapshot from wordbook_release_items where release_id=${published.releaseId}`
    expect(stillFrozen?.content_snapshot).toMatchObject({ learningPriority: 'high' })
    const priorityPlan = await getWordbookPublishPlan(manualBook.wordbookId, actor)
    expect(priorityPlan.counts.priorityChanged).toBe(1)
    expect(priorityPlan.hasChanges).toBe(true)
    expect(priorityPlan.entries.find((entry) => entry.wordId === revision.word_id)).toMatchObject({
      change: 'update',
      priorityChanged: true,
      audioChanged: false,
    })
    const { readPublishingSummary } = await import('@/modules/operational-overview/publishing')
    const overview = await readPublishingSummary(app, 'local', 'fake')
    expect(overview.items.find((item) => item.id === manualBook.wordbookId)).toMatchObject({
      update: 1,
    })
    expect((await getWordbookPublishPlan(firstGroup.wordbook_id, actor)).publishWordIds).toEqual([
      revision.word_id,
    ])
    const nextManual = await content.createNextWordRevision(
      revision.word_id,
      actor,
      manual.revisionId,
    )
    expect(nextManual.revisionId).not.toBe(manual.revisionId)
    const [nextManualRow] =
      await app`select revision_number from word_revisions where id=${nextManual.revisionId}`
    expect(nextManualRow?.revision_number).toBe(2)
    expect(await client.listActiveReleaseItems({ wordbookId: manualBook.wordbookId })).toEqual(
      frozen,
    )
    expect(
      (await app`select status from wordbook_releases where id=${published.releaseId}`)[0]?.status,
    ).toBe('active')
    // Existing content exchange keeps all three scopes and can re-import without crossing them.
    const { FakeObjectStorageProvider } = await import('@/modules/object-storage')
    const exchangeStorage = new FakeObjectStorageProvider()
    const exchangeDirectory = join(temporary, 'exchange')
    const { db } = await import('@/db/client')
    const exchange = await import('../scripts/content-migration/export-package')
    const exchangePackage = await import('../scripts/content-migration/package')
    const importer = await import('../scripts/content-migration/import-package')
    const exported = await exchange.exportContentMigrationPackage({
      database: db,
      outputDirectory: exchangeDirectory,
      sourceEnvironment: 'test',
      storage: exchangeStorage,
      lemmas: ['themelexeme'],
      statuses: ['draft', 'in_review', 'approved'],
    })
    expect(exported.revisions).toBe(3)
    const packageInput = await exchangePackage.loadContentMigrationPackage(exchangeDirectory)
    expect(
      new Set(packageInput.manifest.revisions.map((entry) => entry.revision.themeId)).size,
    ).toBe(3)
    const imported = await importer.importContentMigrationPackage({
      database: db,
      package: packageInput,
      adminEmail: `${actor.adminUserId}@theme.test`,
      storage: exchangeStorage,
    })
    expect(imported.revisions.inserted).toBe(0)
    expect(imported.revisions.matched).toBe(3)
    await revisionContent.updateDraftRevisionContent(
      nextManual.revisionId,
      { modules: generated.packageValue.modules },
      actor,
    )
    expect(
      (await loadReviewReadiness([nextManual.revisionId])).get(nextManual.revisionId)?.reasons,
    ).not.toContain('content_owner_unavailable')
    await content.submitWordRevisions({ revisionIds: [nextManual.revisionId] }, actor)
    await content.returnWordRevision(nextManual.revisionId, '调整内容', actor)
    await content.submitWordRevision(nextManual.revisionId, undefined, actor)
    await content.approveWordRevisions({ revisionIds: [nextManual.revisionId] }, actor)
    await expect(
      tts.createManualTtsJob({ revisionIds: [nextManual.revisionId] }, actor),
    ).resolves.toBeDefined()
    expect(await client.listActiveReleaseItems({ wordbookId: manualBook.wordbookId })).toEqual(
      frozen,
    )
    await purposesService.setLearningPurposeArchived(firstGroup.purpose_id, false, actor)
    // Failed confirmation rolls new theme/Word registration back as a unit.
    const invalid = await proposal('回滚主题测试', ['新场景'])
    await expect(
      approvals.approveGenerationSchemeProposal(
        {
          proposalId: invalid.id,
          expectedContentHash: invalid.contentHash,
          expectedTargetVersion: invalid.expectedTargetVersion,
          title: '回滚',
          purposes: [
            {
              purposeCode,
              createPurpose: false,
              name: '错误目标',
              titleEn: 'Wrong',
              existingWordbookId: firstGroup.wordbook_id,
              theme: { mode: 'new', name: '回滚主题测试' },
              selection: { mode: 'explicit_words', lemmas: ['themelexeme'] },
            },
          ],
          automaticTts: { enabled: false },
        },
        actor,
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await app`select id from content_themes where name='回滚主题测试'`).toHaveLength(0)
    expect(await app`select id from words where normalized_lemma='themelexeme'`).toHaveLength(1)
  }, 60000)

  it('retains identity through rename and rejects generation under an archived theme', async () => {
    await service.renameContentTheme(themeId, '留学生活', actor)
    expect((await service.getContentTheme(themeId, actor))?.id).toBe(themeId)
    await service.setContentThemeArchived(themeId, true, actor)
    expect((await service.listContentThemes({}, actor)).some((theme) => theme.id === themeId)).toBe(
      false,
    )
    const { db } = await import('@/db/client')
    await expect(
      db.transaction((tx) => service.lockThemeForNewUse(themeId, actor, tx)),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    await service.setContentThemeArchived(themeId, false, actor)
    // ADR 0113: a theme does not depend on a source, so archiving one no longer blocks it.
    await app`update content_sources set archived_at=now() where id=${sourceId}`
    await expect(
      db.transaction((tx) => service.lockThemeForNewUse(themeId, actor, tx)),
    ).resolves.toMatchObject({ id: themeId })
    expect((await service.getContentTheme(themeId, actor))?.name).toBe('留学生活')
  })
})

describe('purpose and theme lifecycle management', () => {
  it('renames a purpose without changing its code and recreates its old name with a fallback code', async () => {
    const purposes = await import('@/modules/content/generation/learning-purpose-service')
    const { db } = await import('@/db/client')
    const original = await db.transaction((tx) =>
      purposes.ensureLearningPurpose('用途改名测试', tx),
    )
    const other = await db.transaction((tx) => purposes.ensureLearningPurpose('已有用途名称', tx))
    await expect(
      purposes.renameLearningPurpose(original.id, ' 已有用途名称 ', actor),
    ).rejects.toMatchObject({ code: 'CONFLICT', fieldErrors: { name: ['已有同名学习用途'] } })
    await purposes.renameLearningPurpose(original.id, '用途新名称', actor)
    expect(await purposes.findLearningPurpose('用途新名称')).toMatchObject({
      id: original.id,
      code: original.code,
    })
    const recreated = await db.transaction((tx) =>
      purposes.ensureLearningPurpose('用途改名测试', tx),
    )
    expect(recreated.id).not.toBe(original.id)
    expect(recreated.code).not.toBe(original.code)
    const { learningPurposeCodeSchema } = await import(
      '@/modules/content/generation/learning-purpose'
    )
    expect(learningPurposeCodeSchema.safeParse(recreated.code).success).toBe(true)
    expect(
      (await db.transaction((tx) => purposes.ensureLearningPurpose('用途改名测试', tx))).code,
    ).toBe(recreated.code)
    expect(other.id).not.toBe(original.id)
    const [audit] =
      await app`select metadata from audit_logs where action='learning_purpose.renamed' and target_id=${original.id}`
    expect(audit?.metadata).toMatchObject({ previousName: '用途改名测试', name: '用途新名称' })
  })

  it('archives and restores purposes idempotently with audit, blocking new use and rename', async () => {
    const purposes = await import('@/modules/content/generation/learning-purpose-service')
    const { db } = await import('@/db/client')
    const purpose = await db.transaction((tx) => purposes.ensureLearningPurpose('归档用途测试', tx))
    await purposes.setLearningPurposeArchived(purpose.id, true, actor)
    await purposes.setLearningPurposeArchived(purpose.id, true, actor)
    await expect(
      purposes.renameLearningPurpose(purpose.id, '归档用途改名', actor),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    await expect(
      db.transaction((tx) => purposes.ensureLearningPurpose('归档用途测试', tx)),
    ).rejects.toMatchObject({ code: 'INVALID_STATE', message: '学习用途已归档' })
    expect((await purposes.listLearningPurposes()).some((row) => row.id === purpose.id)).toBe(false)
    expect(
      (
        await purposes.listLearningPurposesForAdmin(
          { archived: 'archived', query: '归档用途测试' },
          actor,
        )
      ).map((row) => row.id),
    ).toEqual([purpose.id])
    await purposes.setLearningPurposeArchived(purpose.id, false, actor)
    await purposes.setLearningPurposeArchived(purpose.id, false, actor)
    expect(
      await app`select action from audit_logs where target_id=${purpose.id} order by created_at`,
    ).toEqual([{ action: 'learning_purpose.archived' }, { action: 'learning_purpose.restored' }])
    expect(await purposes.findLearningPurpose('归档用途测试')).toMatchObject({
      id: purpose.id,
      archivedAt: null,
    })
  })

  it('requires restoring an archived theme before rename, scope append or new use', async () => {
    const theme = await service.createContentTheme(
      { name: '独立主题管理测试', scenes: ['初始场景'] },
      actor,
    )
    await service.setContentThemeArchived(theme.id, true, actor)
    await expect(service.renameContentTheme(theme.id, '归档主题改名', actor)).rejects.toMatchObject(
      { code: 'INVALID_STATE' },
    )
    await expect(
      service.appendContentThemeScope(
        theme.id,
        theme.scope.id,
        { scenes: ['初始场景', '新增场景'] },
        actor,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    await expect(
      service.createContentTheme({ name: '独立主题管理测试', scenes: ['其他场景'] }, actor),
    ).rejects.toMatchObject({ code: 'CONFLICT', fieldErrors: { name: ['已有同名主题'] } })
    const { db } = await import('@/db/client')
    await expect(
      db.transaction((tx) => service.lockThemeForNewUse(theme.id, actor, tx)),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    await expect(
      db.transaction((tx) => service.lockThemeForExistingContent(theme.id, actor, tx)),
    ).resolves.toMatchObject({ id: theme.id })
    expect((await service.listContentThemeOptions(actor)).some((row) => row.id === theme.id)).toBe(
      false,
    )
    expect(
      (await service.listContentThemeOptions(actor, { includeArchived: true })).some(
        (row) => row.id === theme.id,
      ),
    ).toBe(true)
    await service.setContentThemeArchived(theme.id, false, actor)
    await service.renameContentTheme(theme.id, '独立主题新名称', actor)
    await service.appendContentThemeScope(
      theme.id,
      theme.scope.id,
      { scenes: ['初始场景', '新增场景'] },
      actor,
    )
    expect(
      await service.listThemesForAdmin({ archived: 'active', query: '独立主题新名称' }, actor),
    ).toMatchObject([
      {
        id: theme.id,
        scope: { revisionNumber: 2, scenes: ['初始场景', '新增场景'] },
        wordbooks: [],
      },
    ])
  })

  it('renames and appends scenes in one save, checking the scope even when nothing changes', async () => {
    const theme = await service.createContentTheme(
      { name: '一次保存测试', scenes: ['场景甲'] },
      actor,
    )
    // Only the added scenes are sent; the service keeps the existing ones (review cycle 1).
    await service.updateContentTheme(
      theme.id,
      { name: '一次保存测试改名', expectedScopeRevisionId: theme.scope.id, scenes: ['场景乙'] },
      actor,
    )
    const saved = await service.getContentTheme(theme.id, actor)
    expect(saved).toMatchObject({
      name: '一次保存测试改名',
      scope: { revisionNumber: 2, scenes: ['场景甲', '场景乙'] },
    })
    if (!saved) throw new Error('missing saved theme')
    // A stale form fails even when it changes nothing.
    await expect(
      service.updateContentTheme(
        theme.id,
        { name: saved.name, expectedScopeRevisionId: theme.scope.id, scenes: [] },
        actor,
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    // The scene limit counts existing plus added scenes and reports on the scenes field.
    const many = Array.from({ length: 40 }, (_, index) => `新增场景${index}`)
    await expect(
      service.updateContentTheme(
        theme.id,
        { name: saved.name, expectedScopeRevisionId: saved.scope.id, scenes: many },
        actor,
      ),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      fieldErrors: { scenes: [expect.any(String)] },
    })
    await service.setContentThemeArchived(theme.id, true, actor)
    await expect(
      service.updateContentTheme(
        theme.id,
        { name: saved.name, expectedScopeRevisionId: saved.scope.id, scenes: [] },
        actor,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
  })
})

describe('theme names are unique without a source (ADR 0113)', () => {
  it('drops the theme source column and keeps the purpose lifecycle columns', async () => {
    const columns = await app<{ table_name: string; column_name: string; is_nullable: string }[]>`
      select table_name, column_name, is_nullable from information_schema.columns
      where table_schema=${namespace}
        and ((table_name='content_themes' and column_name='source_id')
          or (table_name='learning_purposes' and column_name in ('archived_at','updated_at')))
      order by table_name, column_name`
    expect(columns).toEqual([
      { table_name: 'learning_purposes', column_name: 'archived_at', is_nullable: 'YES' },
      { table_name: 'learning_purposes', column_name: 'updated_at', is_nullable: 'NO' },
    ])
  })

  it('rejects a normalized duplicate on create and rename', async () => {
    await service.createContentTheme({ name: 'Campus Life', scenes: ['食堂'] }, actor)
    const report = await service.createContentTheme(
      { name: '实验报告', scenes: ['数据记录'] },
      actor,
    )

    await expect(
      service.createContentTheme({ name: ' ＣＡＭＰＵＳ   life ', scenes: ['宿舍'] }, actor),
    ).rejects.toMatchObject({ code: 'CONFLICT', message: '已有同名主题' })

    await expect(service.renameContentTheme(report.id, 'campus life', actor)).rejects.toMatchObject(
      { code: 'CONFLICT', message: '已有同名主题' },
    )
    expect((await service.getContentTheme(report.id, actor))?.name).toBe('实验报告')

    // The database index enforces the same rule for writes that bypass the service.
    await expect(
      app`insert into content_themes(name,normalized_name,created_by_admin_user_id)
        values('Campus Life','campus life',${actor.adminUserId})`,
    ).rejects.toMatchObject({
      code: '23505',
      constraint_name: 'content_themes_normalized_name_idx',
    })
  })

  it('lets only one of two concurrent same-name creates succeed', async () => {
    const results = await Promise.allSettled(
      [0, 1].map(() => service.createContentTheme({ name: '并发主题', scenes: ['一'] }, actor)),
    )
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const [rejected] = results.filter((result) => result.status === 'rejected')
    expect(rejected?.reason).toMatchObject({ code: 'CONFLICT', message: '已有同名主题' })
  })
})
