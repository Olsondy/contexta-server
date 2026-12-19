import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ContentActor } from '@/modules/content/service-contracts'
import { createTestContentTheme } from './fixtures/content-theme'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

if (process.env.CONTEXTA_DATABASE_NAME !== 'contexta_test' || !process.env.CONTEXTA_TEST_SCHEMA) {
  throw new Error('Learning priority integration tests require the isolated contexta_test schema')
}
process.env.BETTER_AUTH_SECRET ??= 'learning-priority-integration-secret-at-least-32-chars'
const sql = postgres(process.env.DATABASE_URL ?? '', { max: 2, prepare: false })

type Priority = typeof import('@/modules/content/learning-priority/service')
type Content = typeof import('@/modules/content/service')
let priority: Priority
let content: Content

const f = {
  adminId: '',
  purposeId: '',
  otherPurposeId: '',
  themeA: '',
  themeB: '',
  words: {} as Record<string, string>,
}

function actor(role: ContentActor['role'] = 'admin'): ContentActor {
  return { adminUserId: f.adminId, role, requestId: 'req_learning_priority' }
}

async function createWordbook(purposeId: string, themeId: string, name: string) {
  const [row] = await sql<Array<{ id: string }>>`
    insert into wordbooks (code, name, title_en, purpose_id, theme_id, cover_preset_key, created_by_admin_user_id)
    values (${`lp-${randomUUID()}`}, ${name}, ${name}, ${purposeId}, ${themeId}, 'arch-book', ${f.adminId})
    returning id
  `
  if (!row) throw new Error('Failed to create wordbook')
  return row.id
}

async function addMembers(wordbookId: string, lemmas: string[]) {
  for (const [index, lemma] of lemmas.entries()) {
    await sql`insert into wordbook_words (wordbook_id, word_id, position, created_by_admin_user_id)
      values (${wordbookId}, ${f.words[lemma] ?? ''}, ${index + 1}, ${f.adminId})`
  }
}

beforeAll(async () => {
  priority = await import('@/modules/content/learning-priority/service')
  content = await import('@/modules/content/service')
  const [admin] = await sql<Array<{ id: string }>>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!admin) throw new Error('Learning priority tests require an administrator')
  f.adminId = admin.id
  const [source] = await sql<Array<{ id: string }>>`
    insert into content_sources (name, kind, license_note, created_by_admin_user_id)
    values (${`Priority ${randomUUID()}`}, 'manual', '集成测试原创来源', ${admin.id}) returning id
  `
  if (!source) throw new Error('Failed to create source')
  f.themeA = (await createTestContentTheme(sql, admin.id, '综合语境')).themeId
  f.themeB = (await createTestContentTheme(sql, admin.id, '留学生活')).themeId
  f.purposeId = (await ensureTestLearningPurpose(sql, '雅思')).id
  f.otherPurposeId = (await ensureTestLearningPurpose(sql, '托福')).id
  for (const lemma of ['abandon', 'absorb', 'abstract', 'retired', 'stray']) {
    const [word] = await sql<Array<{ id: string }>>`
      insert into words (lemma, normalized_lemma, created_by_admin_user_id)
      values (${lemma}, ${lemma}, ${admin.id}) returning id
    `
    if (!word) throw new Error('Failed to create word')
    f.words[lemma] = word.id
  }
  const bookA = await createWordbook(f.purposeId, f.themeA, '雅思词汇·综合语境')
  const bookA2 = await createWordbook(f.purposeId, f.themeA, '雅思精选·综合语境')
  const bookB = await createWordbook(f.purposeId, f.themeB, '雅思词汇·留学生活')
  const bookOther = await createWordbook(f.otherPurposeId, f.themeA, '托福词汇·综合语境')
  await addMembers(bookA, ['abandon', 'absorb', 'abstract', 'retired'])
  await addMembers(bookA2, ['abandon'])
  await addMembers(bookB, ['abandon', 'absorb'])
  await addMembers(bookOther, ['abandon'])
  await sql`update words set archived_at = now() where id = ${f.words.retired ?? ''}`
})

afterAll(async () => {
  await sql.end()
})

const scopeA = () => ({ purposeId: f.purposeId, themeId: f.themeA })

describe('learning priority per purpose, theme and Word', () => {
  it('lists the scopes that have wordbooks, merging wordbooks of one scope', async () => {
    const options = await priority.listPriorityScopeOptions(actor())
    const ielts = options.find((item) => item.purposeId === f.purposeId)
    expect(ielts?.themes.map((theme) => theme.themeName).sort()).toEqual(['留学生活', '综合语境'])
    expect(ielts?.themes.find((theme) => theme.themeId === f.themeA)?.wordbookNames).toEqual([
      '雅思精选·综合语境',
      '雅思词汇·综合语境',
    ])
  })

  it('appends a decision, projects the current value and audits it', async () => {
    const wordId = f.words.abandon ?? ''
    const result = await priority.setWordLearningPriority(
      { wordId, ...scopeA(), level: 'high', reasonZh: '通用高频' },
      actor(),
    )
    expect(result).toEqual({ changed: true })
    const again = await priority.setWordLearningPriority(
      { wordId, ...scopeA(), level: 'high', reasonZh: '通用高频' },
      actor(),
    )
    expect(again).toEqual({ changed: false })

    const scopes = (
      await priority.loadWordPriorityScopes([wordId], { purposeId: null, themeId: null }, actor())
    ).get(wordId)
    expect(scopes?.map((scope) => [scope.purposeId, scope.themeId, scope.level])).toHaveLength(3)
    const a = scopes?.find((scope) => scope.purposeId === f.purposeId && scope.themeId === f.themeA)
    expect(a).toMatchObject({ level: 'high', reasonZh: '通用高频' })
    expect(a?.wordbookNames).toHaveLength(2)

    const history =
      await sql`select level, basis from word_learning_priority_assessments where word_id = ${wordId}`
    expect(history).toEqual([{ level: 'high', basis: 'editorial' }])
    const audit =
      await sql`select action, metadata from audit_logs where target_id = ${wordId} and action like 'word.learning_priority%'`
    expect(audit).toHaveLength(1)
    expect(audit[0]?.metadata).toMatchObject({ level: 'high', previousLevel: null })
  })

  it('clears a value without rewriting history', async () => {
    const wordId = f.words.abandon ?? ''
    await priority.setWordLearningPriority({ wordId, ...scopeA(), level: 'none' }, actor())
    const current =
      await sql`select * from word_learning_priorities where word_id = ${wordId} and theme_id = ${f.themeA} and purpose_id = ${f.purposeId}`
    expect(current).toHaveLength(0)
    const history =
      await sql`select level from word_learning_priority_assessments where word_id = ${wordId} order by created_at`
    expect(history.map((row) => row.level)).toEqual(['high', null])
    await expect(
      sql`update word_learning_priority_assessments set reason_zh = 'x' where word_id = ${wordId}`,
    ).rejects.toThrow(/append-only/)
    await expect(
      sql`delete from word_learning_priority_assessments where word_id = ${wordId}`,
    ).rejects.toThrow(/append-only/)
  })

  it('rejects a missing reason, a scope the Word is not in and archived Words', async () => {
    await expect(
      priority.setWordLearningPriority(
        { wordId: f.words.absorb ?? '', ...scopeA(), level: 'low', reasonZh: ' ' },
        actor(),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    await expect(
      priority.setWordLearningPriority(
        { wordId: f.words.stray ?? '', ...scopeA(), level: 'low', reasonZh: '不在词本' },
        actor(),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    await expect(
      priority.setWordLearningPriority(
        { wordId: f.words.retired ?? '', ...scopeA(), level: 'low', reasonZh: '已归档' },
        actor(),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
  })

  it('sets one scope in bulk and skips archived and non-member Words', async () => {
    const result = await priority.setWordsLearningPriority(
      {
        wordIds: ['abandon', 'absorb', 'abstract', 'retired', 'stray'].map(
          (lemma) => f.words[lemma] ?? '',
        ),
        ...scopeA(),
        level: 'medium',
        reasonZh: '学术阅读常见',
      },
      actor(),
    )
    expect(result).toEqual({
      changedCount: 3,
      unchangedCount: 0,
      skippedArchivedCount: 1,
      skippedOutsideScopeCount: 1,
    })
    const audit =
      await sql`select metadata from audit_logs where action = 'words.learning_priority_bulk_set'`
    expect(audit).toHaveLength(1)
    expect(audit[0]?.metadata).toMatchObject({ count: 3 })
  })

  it('filters the Word registry by range and priority', async () => {
    await priority.setWordLearningPriority(
      {
        wordId: f.words.abandon ?? '',
        purposeId: f.purposeId,
        themeId: f.themeB,
        level: 'low',
        reasonZh: '留学生活少见',
      },
      actor(),
    )
    const lemmas = async (input: Parameters<Content['listBaseWords']>[0]) =>
      (await content.listBaseWords({ archived: 'all', ...input }, actor())).items
        .map((item) => item.lemma)
        .sort()
    const ieltsA = { purposeId: f.purposeId, themeId: f.themeA }
    const ielts = { purposeId: f.purposeId, themeId: null }
    expect(await lemmas({ priorityRange: ieltsA })).toEqual([
      'abandon',
      'absorb',
      'abstract',
      'retired',
    ])
    expect(await lemmas({ priorityRange: ieltsA, priority: 'medium' })).toEqual([
      'abandon',
      'absorb',
      'abstract',
    ])
    expect(await lemmas({ priorityRange: ieltsA, priority: 'unset' })).toEqual(['retired'])
    // absorb is unset in 留学生活; abandon is set in both IELTS themes.
    expect(await lemmas({ priorityRange: ielts, priority: 'has-unset' })).toEqual([
      'absorb',
      'retired',
    ])
    expect(await lemmas({ priorityRange: ielts, priority: 'complete' })).toEqual([
      'abandon',
      'abstract',
    ])
    // Across all purposes abandon is still unset for 托福; stray belongs to no wordbook.
    expect(await lemmas({ priority: 'has-unset' })).toContain('abandon')
    expect(await lemmas({})).toContain('stray')
  })

  it('reads every scope of one Word for the detail sheet', async () => {
    const detail = await priority.getWordPriorityDetail(f.words.abandon ?? '', actor())
    expect(detail?.scopes.map((scope) => scope.level)).toHaveLength(3)
    expect(await priority.getWordPriorityDetail(randomUUID(), actor())).toBeNull()
    expect(await priority.getWordPriorityDetail('not-a-uuid', actor())).toBeNull()
  })

  it('filters values that differ from the word-list suggestion', async () => {
    const lemmas = async (input: Parameters<Content['listBaseWords']>[0]) =>
      (await content.listBaseWords({ archived: 'all', ...input }, actor())).items
        .map((item) => item.lemma)
        .sort()
    // abandon (NGSL 1965), absorb (NAWL) and abstract (NGSL 2721) are all suggested high.
    expect(await lemmas({ priorityRange: scopeA(), priority: 'differs' })).toEqual([
      'abandon',
      'absorb',
      'abstract',
    ])
    expect(
      await lemmas({
        priorityRange: { purposeId: f.purposeId, themeId: null },
        priority: 'has-differs',
      }),
    ).toEqual(['abandon', 'absorb', 'abstract'])
  })

  it('rolls automatic adoption back with its transaction and skips archived or unrelated words', async () => {
    const { db } = await import('@/db/client')
    const batchId = randomUUID()
    const input = {
      ...scopeA(),
      batchId,
      wordIds: ['abandon', 'absorb', 'retired', 'stray'].map((lemma) => f.words[lemma] ?? ''),
    }
    const before = await sql`select id from word_learning_priority_assessments`
    await expect(
      db.transaction(async (tx) => {
        const result = await priority.fillSchemeLearningPrioritiesWithTransaction(
          input,
          actor(),
          tx,
        )
        expect(result).toMatchObject({
          changedCount: 0,
          skippedArchivedCount: 1,
          skippedOutsideScopeCount: 1,
        })
        // Another scope has an unset value, so exercise actual writes and their rollback as well.
        expect(
          await priority.fillSchemeLearningPrioritiesWithTransaction(
            { ...input, themeId: f.themeB },
            actor(),
            tx,
          ),
        ).toMatchObject({ changedCount: 1 })
        throw new Error('Abort scheme confirmation')
      }),
    ).rejects.toThrow('Abort scheme confirmation')
    expect(await sql`select id from word_learning_priority_assessments`).toEqual(before)
    expect(
      await sql`select id from audit_logs where metadata->>'batchId' = ${batchId}`,
    ).toHaveLength(0)
  })

  it('adopts suggestions as word-list decisions and only fills unset scopes in bulk', async () => {
    const all = { query: '', archived: 'active' as const, priority: 'all' as const }
    const everywhere = { purposeId: null, themeId: null }
    // Unset: absorb in 留学生活 and abandon in 托福; the archived Word is never counted.
    expect(await priority.previewSuggestionFill({ ...all, range: everywhere }, actor())).toEqual({
      pairCount: 2,
      wordCount: 2,
      byLevel: { high: 2, medium: 0, low: 0 },
      noSuggestionCount: 0,
    })

    const chosen = await priority.adoptLearningPrioritySuggestions(
      {
        mode: 'scope-words',
        wordIds: ['abandon', 'retired', 'stray'].map((lemma) => f.words[lemma] ?? ''),
        ...scopeA(),
      },
      actor(),
    )
    expect(chosen).toMatchObject({
      changedCount: 1,
      skippedArchivedCount: 1,
      skippedOutsideScopeCount: 1,
    })
    const [adopted] = await sql`
      select a.level, a.basis, a.reason_zh, a.reference, p.basis as current_basis
      from word_learning_priorities p
      join word_learning_priority_assessments a on a.id = p.assessment_id
      where p.word_id = ${f.words.abandon ?? ''} and p.purpose_id = ${f.purposeId}
        and p.theme_id = ${f.themeA}
    `
    expect(adopted).toEqual({
      level: 'high',
      basis: 'wordlist_reference',
      reason_zh: '依据词表：NGSL 第 1965 位',
      reference: { ruleVersion: 'wordlist-reference.v1', list: 'NGSL 1.2', rank: 1965 },
      current_basis: 'wordlist_reference',
    })

    // absorb keeps its medium in 综合语境 and is filled only in 留学生活.
    const word = await priority.adoptLearningPrioritySuggestions(
      { mode: 'word-unset', wordId: f.words.absorb ?? '' },
      actor(),
    )
    expect(word).toMatchObject({ changedCount: 1, byLevel: { high: 1, medium: 0, low: 0 } })
    const absorb = await sql`
      select theme_id, level from word_learning_priorities
      where word_id = ${f.words.absorb ?? ''} and purpose_id = ${f.purposeId} order by level
    `
    expect(absorb.map((row) => [row.theme_id, row.level]).sort()).toEqual(
      [
        [f.themeA, 'medium'],
        [f.themeB, 'high'],
      ].sort(),
    )

    // The registration date filter narrows the bulk fill exactly as it narrows the list.
    const beforeRegistration = { createdFrom: '2000-01-01', createdTo: '2000-01-31' }
    expect(
      await priority.previewSuggestionFill(
        { ...all, range: everywhere, ...beforeRegistration },
        actor(),
      ),
    ).toMatchObject({ pairCount: 0 })
    expect(
      await priority.adoptLearningPrioritySuggestions(
        { mode: 'range-unset', purposeId: f.otherPurposeId, ...beforeRegistration },
        actor(),
      ),
    ).toMatchObject({ changedCount: 0 })

    const range = await priority.adoptLearningPrioritySuggestions(
      { mode: 'range-unset', purposeId: f.otherPurposeId },
      actor(),
    )
    expect(range.changedCount).toBe(1)
    expect(
      await priority.previewSuggestionFill({ ...all, range: everywhere }, actor()),
    ).toMatchObject({ pairCount: 0 })
    const audit = await sql`
      select metadata from audit_logs where action = 'words.learning_priority_suggestions_adopted'
      order by created_at
    `
    expect(audit.map((row) => row.metadata.mode)).toEqual([
      'scope-words',
      'word-unset',
      'range-unset',
    ])
  })
})
