import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { adminAccessControl, betterAuthAdminRoles } from '@/modules/auth/roles'
import type { ContentActor } from '@/modules/content/service-contracts'
import { createTestContentTheme } from './fixtures/content-theme'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

// The integration config supplies a dedicated schema and tears down all fixtures, including
// append-only audit/theme history. Never fall back to the development database.
if (process.env.CONTEXTA_DATABASE_NAME !== 'contexta_test' || !process.env.CONTEXTA_TEST_SCHEMA) {
  throw new Error('Base Word integration tests require the isolated contexta_test configuration')
}
const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error('DATABASE_URL is required for base Word integration tests')
process.env.BETTER_AUTH_SECRET ??= 'base-word-integration-secret-at-least-32-characters'
const app = postgres(databaseUrl, { max: 1, prepare: false })

type ContentService = typeof import('@/modules/content/service')
let content: ContentService
let adminUserId = ''

function actor(role: ContentActor['role'] = 'admin'): ContentActor {
  return { adminUserId, role, requestId: 'req_base_word_management' }
}

async function register(lemma: string, creator = actor()) {
  return (await content.createWord({ lemma }, creator)).wordId
}

async function storedWord(id: string) {
  const [row] = await app`select * from words where id = ${id}`
  if (!row) throw new Error('Missing base Word fixture')
  return row
}

async function auditEvents(id: string) {
  return app`
    select id, created_at, action, actor_admin_user_id, target_type, target_id, request_id, metadata
    from audit_logs where target_type = 'word' and target_id = ${id} order by action
  `
}

async function productionCounts() {
  const [row] = await app`
    select
      (select count(*)::int from word_revisions) as revisions,
      (select count(*)::int from approved_generation_schemes) as schemes,
      (select count(*)::int from generation_batches) as batches,
      (select count(*)::int from generation_runs) as runs,
      (select count(*)::int from generation_selection_snapshots) as selections,
      (select count(*)::int from tts_jobs) as audio_jobs,
      (select count(*)::int from tts_job_items) as audio_items,
      (select count(*)::int from tts_bulk_export_jobs) as audio_exports,
      (select count(*)::int from wordbooks) as wordbooks,
      (select count(*)::int from wordbook_words) as memberships
  `
  return row
}

beforeAll(async () => {
  content = await import('@/modules/content/service')
  const [admin] = await app<{ id: string }[]>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!admin) throw new Error('The integration database requires a bootstrap administrator')
  adminUserId = admin.id
})

afterEach(() => vi.restoreAllMocks())
afterAll(async () => {
  await app.end()
})

describe('base Word registry projection', () => {
  it('returns an empty page before any Words are registered', async () => {
    expect(await content.listBaseWords({}, actor())).toEqual({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
    })
  })

  it('returns only base metadata with each Word creator, without writing on reads', async () => {
    const prefix = randomUUID()
    const creatorId = randomUUID()
    await app`insert into admin_users (id, name, email, email_verified, role)
      values (${creatorId}, 'Registry editor', ${`${creatorId}@test.local`}, true, 'editor')`
    const first = await register(`${prefix} First`)
    const second = await register(`${prefix} Second`, {
      ...actor('editor'),
      adminUserId: creatorId,
    })
    const before = await storedWord(second)
    const events = await auditEvents(second)
    const result = await content.listBaseWords({ query: prefix }, actor('editor'))
    const [creator] = await app`select name from admin_users where id = ${adminUserId}`

    expect(result.total).toBe(2)
    expect(result.items.find((word) => word.id === first)?.createdByName).toBe(creator?.name)
    expect(result.items.find((word) => word.id === second)).toEqual({
      id: second,
      lemma: `${prefix} Second`,
      registrationMethod: 'manual',
      archivedAt: null,
      createdByName: 'Registry editor',
      createdAt: before.created_at,
    })
    expect(await storedWord(second)).toEqual(before)
    expect(await auditEvents(second)).toEqual(events)
  })

  it('normalizes case and whitespace for substring search while preserving display spelling', async () => {
    const prefix = randomUUID()
    const id = await register(`  ${prefix} Take \t  Care  `)
    await register(`${prefix} Take Chances`)
    const result = await content.listBaseWords(
      // Line breaks separate entries of a multi-word search, so only spaces and tabs here.
      { query: `  ${prefix.toUpperCase()}   TAKE \t CARE  ` },
      actor(),
    )
    expect(result.total).toBe(1)
    expect(result.items).toMatchObject([{ id, lemma: `${prefix} Take \t  Care` }])
    expect((await content.listBaseWords({ query: ' \t\n ' }, actor())).total).toBe(
      (await content.listBaseWords({}, actor())).total,
    )
  })

  it.each([
    ['rate%one', 'rateXone'],
    ['under_score', 'underXscore'],
    ['path\\leaf', 'pathleaf'],
  ])('treats LIKE metacharacters literally in %s', async (literal, decoy) => {
    const prefix = randomUUID()
    const id = await register(`${prefix} ${literal}`)
    await register(`${prefix} ${decoy}`)
    const result = await content.listBaseWords(
      { query: `${prefix} ${literal}`, pageSize: 1 },
      actor(),
    )
    expect(result.total).toBe(1)
    expect(result.items.map((word) => word.id)).toEqual([id])
  })

  it('paginates with stable timestamp/ID ordering and existing page bounds', async () => {
    const prefix = randomUUID()
    // Equal timestamps exercise the deterministic ID tie-breaker across page boundaries.
    const rows = await app<{ id: string; lemma: string }[]>`
      insert into words (lemma, normalized_lemma, created_at, created_by_admin_user_id)
      select ${prefix} || ' ' || i, ${prefix} || ' ' || i,
        '2026-01-01T00:00:00Z'::timestamptz, ${adminUserId}
      from generate_series(1, 23) as i returning id, lemma
    `
    const oldest = rows.find((word) => word.lemma === `${prefix} 1`)
    const newest = rows.find((word) => word.lemma === `${prefix} 23`)
    if (!oldest || !newest) throw new Error('Missing pagination fixtures')
    await app`update words set created_at = '2025-01-01T00:00:00Z' where id = ${oldest.id}`
    await app`update words set created_at = '2027-01-01T00:00:00Z' where id = ${newest.id}`
    const ordered = [
      newest.id,
      ...rows
        .filter((word) => word.id !== oldest.id && word.id !== newest.id)
        .map((word) => word.id)
        .sort()
        .reverse(),
      oldest.id,
    ]
    const first = await content.listBaseWords({ query: prefix }, actor())
    const second = await content.listBaseWords({ query: prefix, page: 2 }, actor())
    expect(first).toMatchObject({ total: 23, page: 1, pageSize: 20 })
    expect(first.items.map((word) => word.id)).toEqual(ordered.slice(0, 20))
    expect(second).toMatchObject({ total: 23, page: 2, pageSize: 20 })
    expect(second.items.map((word) => word.id)).toEqual(ordered.slice(20))
    expect(await content.listBaseWords({ query: prefix, page: 3 }, actor())).toEqual({
      items: [],
      total: 23,
      page: 3,
      pageSize: 20,
    })
    const minimum = await content.listBaseWords({ query: prefix, page: -3, pageSize: 0 }, actor())
    expect(minimum).toMatchObject({ total: 23, page: 1, pageSize: 1 })
    expect(minimum.items.map((word) => word.id)).toEqual([newest.id])
    const fractional = await content.listBaseWords(
      { query: prefix, page: 2.9, pageSize: 3.9 },
      actor(),
    )
    expect(fractional).toMatchObject({ page: 2, pageSize: 3 })
    expect(fractional.items.map((word) => word.id)).toEqual(ordered.slice(3, 6))
    const maximum = await content.listBaseWords({ query: prefix, pageSize: 101 }, actor())
    expect(maximum).toMatchObject({ total: 23, page: 1, pageSize: 100 })
    expect(maximum.items.map((word) => word.id)).toEqual(ordered)
  })

  it('defaults to active Words and applies archive filters to both rows and counts', async () => {
    const prefix = randomUUID()
    const active = await register(`${prefix} active`)
    const archived = await register(`${prefix} archived`)
    await content.setWordArchived(archived, true, actor())
    for (const filter of [undefined, 'active'] as const) {
      const page = await content.listBaseWords({ query: prefix, archived: filter }, actor())
      expect(page.total).toBe(1)
      expect(page.items.map((word) => word.id)).toEqual([active])
    }
    const page = await content.listBaseWords({ query: prefix, archived: 'archived' }, actor())
    expect(page.total).toBe(1)
    expect(page.items).toMatchObject([{ id: archived, archivedAt: expect.any(Date) }])
    const all = await content.listBaseWords(
      { query: prefix, archived: 'all', pageSize: 1 },
      actor(),
    )
    expect(all.total).toBe(2)
    expect(all.items).toHaveLength(1)
    const noMatch = await content.listBaseWords(
      { query: `${prefix} missing`, archived: 'all' },
      actor(),
    )
    expect(noMatch).toMatchObject({ items: [], total: 0 })
  })
})

describe('base Word bulk archive', () => {
  it('deduplicates IDs, skips archived Words, and preserves identity and registration method', async () => {
    const prefix = randomUUID()
    const manual = await register(`${prefix} manual`)
    const agent = await register(`${prefix} agent`)
    await app`update words set registration_method = 'agent' where id = ${agent}`
    const archived = await register(`${prefix} archived`)
    await content.setWordArchived(archived, true, actor())
    const originals = await Promise.all([manual, agent, archived].map(storedWord))
    const originalEvents = await Promise.all([manual, agent, archived].map(auditEvents))
    const counts = await productionCounts()

    // An update-only role must not need the expensive content-detail/read path.
    vi.spyOn(betterAuthAdminRoles.editor, 'authorize').mockImplementation(
      adminAccessControl.newRole({ content: ['update'] }).authorize,
    )
    expect(
      await content.archiveWords(
        [agent, archived, manual, agent, manual.toUpperCase()],
        actor('editor'),
      ),
    ).toEqual({ archivedCount: 2 })

    for (const [index, id] of [manual, agent].entries()) {
      expect(await storedWord(id)).toEqual({
        ...originals[index],
        archived_at: expect.any(Date),
        updated_at: expect.any(Date),
      })
      expect(await auditEvents(id)).toEqual(
        expect.arrayContaining([
          ...(originalEvents[index] ?? []),
          expect.objectContaining({
            action: 'word.archived',
            actor_admin_user_id: adminUserId,
            target_type: 'word',
            target_id: id,
            request_id: 'req_base_word_management',
            metadata: {},
          }),
        ]),
      )
      expect(await auditEvents(id)).toHaveLength(2)
    }
    expect(await storedWord(archived)).toEqual(originals[2])
    expect(await auditEvents(archived)).toEqual(originalEvents[2])

    const after = await Promise.all([manual, agent, archived].map(storedWord))
    const eventsAfter = await Promise.all([manual, agent, archived].map(auditEvents))
    expect(await content.archiveWords([manual, agent, archived], actor())).toEqual({
      archivedCount: 0,
    })
    expect(await Promise.all([manual, agent, archived].map(storedWord))).toEqual(after)
    expect(await Promise.all([manual, agent, archived].map(auditEvents))).toEqual(eventsAfter)
    expect(await productionCounts()).toEqual(counts)
    await content.setWordArchived(agent, false, actor())
    expect(await storedWord(agent)).toEqual({
      ...originals[1],
      archived_at: null,
      updated_at: expect.any(Date),
    })
  })

  it('fails the whole selection when any valid UUID does not exist', async () => {
    const ids = [await register(randomUUID()), await register(randomUUID())]
    const before = await Promise.all(ids.map(storedWord))
    const events = await Promise.all(ids.map(auditEvents))
    const counts = await productionCounts()
    await expect(
      content.archiveWords([ids[0], randomUUID(), ids[1]], actor()),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    expect(await Promise.all(ids.map(storedWord))).toEqual(before)
    expect(await Promise.all(ids.map(auditEvents))).toEqual(events)
    expect(await productionCounts()).toEqual(counts)
  })

  it('rolls back every archive and prior audit insert if a later audit write fails', async () => {
    const ids = [await register(randomUUID()), await register(randomUUID())]
    const before = await Promise.all(ids.map(storedWord))
    const events = await Promise.all(ids.map(auditEvents))
    const audit = await import('@/modules/audit/service')
    const append = audit.appendAuditLog
    vi.spyOn(audit, 'appendAuditLog')
      .mockImplementationOnce(append)
      .mockRejectedValueOnce(new Error('Injected audit failure'))

    await expect(content.archiveWords(ids, actor())).rejects.toThrow('Injected audit failure')
    expect(await Promise.all(ids.map(storedWord))).toEqual(before)
    expect(await Promise.all(ids.map(auditEvents))).toEqual(events)
  })

  it('serializes overlapping selections without duplicate archive audits or deadlocks', async () => {
    const ids = [await register(randomUUID()), await register(randomUUID())]
    const results = await Promise.all([
      content.archiveWords(ids, actor()),
      content.archiveWords([...ids].reverse(), actor()),
    ])
    expect(results.map((result) => result.archivedCount).sort()).toEqual([0, 2])
    for (const id of ids) {
      expect(await storedWord(id)).toMatchObject({ archived_at: expect.any(Date) })
      expect(
        (await auditEvents(id)).filter((event) => event.action === 'word.archived'),
      ).toHaveLength(1)
    }
  })

  it('validates the raw selection before mutation, including the limit before deduplication', async () => {
    const id = await register(randomUUID())
    const before = await storedWord(id)
    const events = await auditEvents(id)
    for (const rawIds of [
      undefined,
      null,
      id,
      {},
      [],
      [id, 'invalid'],
      [id, 1],
      [id, null],
      [id, {}],
      Array.from({ length: 101 }, () => id),
    ]) {
      await expect(content.archiveWords(rawIds, actor())).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
        fieldErrors: { wordIds: expect.any(Array) },
      })
      expect(await storedWord(id)).toEqual(before)
      expect(await auditEvents(id)).toEqual(events)
    }
  })

  it('accepts 100 Words and writes the existing per-Word archive audit', async () => {
    const prefix = randomUUID()
    const rows = await app<{ id: string }[]>`
      insert into words (lemma, normalized_lemma, created_by_admin_user_id)
      select ${prefix} || ' ' || i, ${prefix} || ' ' || i, ${adminUserId}
      from generate_series(1, 100) as i returning id
    `
    expect(
      await content.archiveWords(
        rows.map((row) => row.id),
        actor(),
      ),
    ).toEqual({
      archivedCount: 100,
    })
    const archived = await app`
      select w.id, w.archived_at, a.action, a.metadata from words w
      join audit_logs a on a.target_id = w.id::text and a.target_type = 'word'
      where w.id in ${app(rows.map((row) => row.id))}
    `
    expect(archived).toHaveLength(100)
    for (const row of archived) {
      expect(row).toMatchObject({
        archived_at: expect.any(Date),
        action: 'word.archived',
        metadata: {},
      })
    }
  })

  it('requires content.update before validation and leaves all state untouched on denial', async () => {
    const id = await register(randomUUID())
    const before = await storedWord(id)
    const events = await auditEvents(id)
    vi.spyOn(betterAuthAdminRoles.editor, 'authorize').mockImplementation(
      adminAccessControl.newRole({ content: ['read'] }).authorize,
    )
    for (const rawIds of [[id], []]) {
      await expect(content.archiveWords(rawIds, actor('editor'))).rejects.toMatchObject({
        code: 'INSUFFICIENT_PERMISSION',
      })
    }
    expect(await storedWord(id)).toEqual(before)
    expect(await auditEvents(id)).toEqual(events)
  })
})

describe('base Word maintenance invariants through existing services', () => {
  it('preserves normalized uniqueness, rejects archived duplicates/edits, and restores the same ID', async () => {
    const prefix = randomUUID()
    const id = await register(`  ${prefix} Mixed \t Case  `)
    const other = await register(`${prefix} Other`)
    const original = await storedWord(id)
    expect(original.lemma).toBe(`${prefix} Mixed \t Case`)
    expect(original.normalized_lemma).toBe(`${prefix} mixed case`)
    expect(original.registration_method).toBe('manual')
    await expect(register(`${prefix.toUpperCase()} MIXED  CASE`)).rejects.toMatchObject({
      code: 'CONFLICT',
      fieldErrors: { lemma: expect.any(Array) },
    })
    await content.setWordArchived(id, true, actor())
    const beforeConflict = await storedWord(other)
    const beforeEvents = await auditEvents(other)
    await expect(register(` ${prefix} mixed\ncase `)).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(
      content.updateWord(other, { lemma: `${prefix} MIXED  CASE` }, actor()),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await storedWord(other)).toEqual(beforeConflict)
    expect(await auditEvents(other)).toEqual(beforeEvents)
    await expect(
      content.updateWord(id, { lemma: `${prefix} renamed` }, actor()),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })

    await content.setWordArchived(id, false, actor())
    await content.updateWord(id, { lemma: ` ${prefix} Renamed \t Word ` }, actor())
    expect(await storedWord(id)).toMatchObject({
      id,
      lemma: `${prefix} Renamed \t Word`,
      normalized_lemma: `${prefix} renamed word`,
      registration_method: 'manual',
      archived_at: null,
      created_at: original.created_at,
      created_by_admin_user_id: original.created_by_admin_user_id,
    })
    expect(
      (await content.listBaseWords({ query: `${prefix} renamed word` }, actor())).items,
    ).toMatchObject([{ id }])
    const events = await auditEvents(id)
    expect(events.map((event) => event.action)).toEqual([
      'word.archived',
      'word.created',
      'word.restored',
      'word.updated',
    ])
    for (const event of events) {
      expect(event).toMatchObject({
        actor_admin_user_id: adminUserId,
        target_type: 'word',
        target_id: id,
        request_id: 'req_base_word_management',
      })
    }
    expect(events.find((event) => event.action === 'word.created')?.metadata).toEqual({
      lemma: original.lemma,
    })
    expect(events.find((event) => event.action === 'word.updated')?.metadata).toEqual({
      lemma: `${prefix} Renamed \t Word`,
    })
    expect(
      await app`select id from words where normalized_lemma = ${original.normalized_lemma}`,
    ).toHaveLength(0)
  })

  it('always registers manually even when the client supplies another registration method', async () => {
    const lemma = randomUUID()
    const { wordId } = await content.createWord({ lemma, registrationMethod: 'agent' }, actor())
    expect(await storedWord(wordId)).toMatchObject({ registration_method: 'manual' })
    expect((await content.listBaseWords({ query: lemma }, actor())).items).toMatchObject([
      { id: wordId, registrationMethod: 'manual' },
    ])
    expect((await auditEvents(wordId))[0]?.metadata).toEqual({ lemma })
  })

  it('validates create/update input without changing Word or audit data on failure', async () => {
    const id = await register(randomUUID())
    const before = await storedWord(id)
    const events = await auditEvents(id)
    const [countBefore] = await app`select count(*)::int as total from words`
    for (const input of [
      { lemma: '' },
      { lemma: ' \t\n' },
      { lemma: 'x'.repeat(121) },
      { lemma: 1 },
      {},
    ]) {
      await expect(content.createWord(input, actor())).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
        fieldErrors: { lemma: expect.any(Array) },
      })
      await expect(content.updateWord(id, input, actor())).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      })
    }
    expect(await storedWord(id)).toEqual(before)
    expect(await auditEvents(id)).toEqual(events)
    expect(await app`select count(*)::int as total from words`).toEqual([countBefore])
    const maximum = await register('x'.repeat(120))
    expect((await storedWord(maximum)).lemma).toHaveLength(120)
  })

  it('enforces read/create/update permissions before any database mutation', async () => {
    const prefix = randomUUID()
    const active = await register(`${prefix} active`)
    const archived = await register(`${prefix} archived`)
    await content.setWordArchived(archived, true, actor())
    const before = await app`select * from words order by id`
    const events = await app`select * from audit_logs order by id`

    // All shipped roles can currently maintain Words. Exercise the Service boundary with
    // real Better Auth read-only/denied policies; SQL and domain services remain real.
    const readOnly = adminAccessControl.newRole({ content: ['read'] })
    const policy = vi
      .spyOn(betterAuthAdminRoles.editor, 'authorize')
      .mockImplementation(readOnly.authorize)
    expect(
      (await content.listBaseWords({ query: prefix, archived: 'all' }, actor('editor'))).total,
    ).toBe(2)
    await expect(register(`${prefix} denied`, actor('editor'))).rejects.toMatchObject({
      code: 'INSUFFICIENT_PERMISSION',
    })
    await expect(
      content.updateWord(active, { lemma: `${prefix} denied` }, actor('editor')),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
    await expect(content.setWordArchived(active, true, actor('editor'))).rejects.toMatchObject({
      code: 'INSUFFICIENT_PERMISSION',
    })
    await expect(content.setWordArchived(archived, false, actor('editor'))).rejects.toMatchObject({
      code: 'INSUFFICIENT_PERMISSION',
    })
    policy.mockImplementation(adminAccessControl.newRole({ content: [] }).authorize)
    await expect(content.listBaseWords({}, actor('editor'))).rejects.toMatchObject({
      code: 'INSUFFICIENT_PERMISSION',
    })
    expect(await app`select * from words order by id`).toEqual(before)
    expect(await app`select * from audit_logs order by id`).toEqual(events)
  })

  it('creates no revisions, schemes, generation/audio tasks, wordbooks or memberships', async () => {
    const before = await productionCounts()
    expect(Object.values(before ?? {}).every((count) => count === 0)).toBe(true)
    const prefix = randomUUID()
    const id = await register(prefix)
    await content.updateWord(id, { lemma: `${prefix} renamed` }, actor())
    await content.setWordArchived(id, true, actor())
    await content.setWordArchived(id, false, actor())
    await content.listBaseWords({ query: prefix, archived: 'all' }, actor())
    expect(await productionCounts()).toEqual(before)
    expect(await auditEvents(id)).toHaveLength(4)
  })

  it('preserves approved content, ownership, membership, frozen Release data and learning facts', async () => {
    const lemma = randomUUID()
    const wordId = await register(lemma)
    const { themeId, scopeId } = await createTestContentTheme(app, adminUserId)
    const { id: purposeId } = await ensureTestLearningPurpose(app)
    const revisionId = randomUUID()
    await app`insert into word_revisions
      (id, word_id, purpose_id, theme_id, theme_scope_revision_id, revision_number,
       status, content_hash, created_by_admin_user_id, approved_by_admin_user_id, approved_at)
      values (${revisionId}, ${wordId}, ${purposeId}, ${themeId}, ${scopeId}, 1,
        'approved', ${'a'.repeat(64)}, ${adminUserId}, ${adminUserId}, now())`
    const [sense] = await app<{ public_id: string }[]>`insert into word_senses
      (word_revision_id, position, part_of_speech, definition_zh, definition_en)
      values (${revisionId}, 1, 'noun', '保留原始词义', 'Original approved definition')
      returning public_id`
    if (!sense) throw new Error('Missing approved sense fixture')
    const wordbookId = randomUUID()
    await app`insert into wordbooks
      (id, code, name, purpose_id, theme_id, cover_preset_key, created_by_admin_user_id)
      values (${wordbookId}, ${randomUUID()}, 'Preserved Wordbook', ${purposeId}, ${themeId}, 'arch-book', ${adminUserId})`
    await app`insert into wordbook_words (wordbook_id, word_id, position, created_by_admin_user_id)
      values (${wordbookId}, ${wordId}, 1, ${adminUserId})`
    const releaseId = randomUUID()
    await app`insert into wordbook_releases
      (id, wordbook_id, environment, version, status, activated_at, created_by_admin_user_id)
      values (${releaseId}, ${wordbookId}, 'local', 1, 'active', now(), ${adminUserId})`
    // Use the same frozen-content shape as learning-facts.integration.test.ts.
    const { releaseContentSnapshotV1Schema } = await import('@/modules/content/release/contracts')
    const { stableGenerationHash } = await import('@/modules/content/generation/stable-hash')
    const questionId = randomUUID()
    const snapshot = releaseContentSnapshotV1Schema.parse({
      schemaVersion: 'release-content-snapshot.v1',
      word: { wordId, lemma },
      revision: { revisionId, contentHash: 'a'.repeat(64) },
      learningPriority: null,
      card: {
        pronunciation: { general: '/test/', british: null, american: null },
        senses: [
          {
            senseId: sense.public_id,
            position: 1,
            partOfSpeech: 'noun',
            definitionZh: '保留原始词义',
            definitionEn: 'Original approved definition',
            usageNoteZh: null,
            examples: [],
          },
        ],
        reading: {
          title: { en: 'Original reading', zh: '原始阅读' },
          paragraphs: [
            { position: 1, textEn: `${lemma} in context.`, translationZh: '测试语境。' },
          ],
          targetOccurrences: [{ paragraph: 1, text: lemma }],
        },
      },
      questions: [
        {
          questionId,
          position: 1,
          focus: 'vocabulary_in_context',
          context: { text: { en: `${lemma} context.`, zh: '题目语境。' }, targetText: lemma },
          prompt: { en: 'Is the word used correctly?', zh: '该词使用正确吗？' },
          explanationZh: '原始解析。',
          evidence: { quote: lemma, explanationZh: '原始证据。' },
          senseId: sense.public_id,
          type: 'true_false',
          answer: true,
        },
      ],
    })
    const snapshotHash = stableGenerationHash(snapshot)
    const releaseItemId = randomUUID()
    await app`insert into wordbook_release_items
      (id, release_id, word_id, word_revision_id, position, snapshot_schema_version,
       snapshot_hash, content_snapshot, frozen_at)
      values (${releaseItemId}, ${releaseId}, ${wordId}, ${revisionId}, 1, ${snapshot.schemaVersion},
        ${snapshotHash}, ${app.json(snapshot)}, now())`

    // Minimal account/session fixtures follow the existing Client media/question-report tests.
    // Completion and events remain scoped to this account, Wordbook and frozen Revision.
    const accountId = randomUUID()
    const sessionId = randomUUID()
    const completedAt = new Date()
    await app`insert into learner_accounts (id) values (${accountId})`
    await app`insert into learning_training_sessions
      (id, account_id, environment, wordbook_id, word_id, release_id, release_item_id,
       word_revision_id, snapshot_schema_version, snapshot_hash, content_snapshot,
       question_count, status, version, completed_at, created_at, updated_at)
      values (${sessionId}, ${accountId}, 'local', ${wordbookId}, ${wordId}, ${releaseId},
        ${releaseItemId}, ${revisionId}, ${snapshot.schemaVersion}, ${snapshotHash},
        ${app.json(snapshot)}, 1, 'completed', 2, ${completedAt}, ${completedAt}, ${completedAt})`
    await app`insert into learning_session_questions
      (session_id, question_id, position, state, selected_answer, correct, handled_at, updated_at)
      values (${sessionId}, ${questionId}, 1, 'answered_correct', '{"value":true}'::jsonb,
        true, ${completedAt}, ${completedAt})`
    await app`insert into learning_events
      (account_id, session_id, question_id, type, client_event_id, answer, correct, occurred_at)
      values (${accountId}, ${sessionId}, ${questionId}, 'answer', ${randomUUID()},
        '{"value":true}'::jsonb, true, ${completedAt}),
        (${accountId}, ${sessionId}, null, 'complete', null, null, null, ${completedAt})`
    await app`insert into learning_word_completions
      (account_id, wordbook_id, word_id, latest_word_revision_id, first_completed_at, latest_completed_at)
      values (${accountId}, ${wordbookId}, ${wordId}, ${revisionId}, ${completedAt}, ${completedAt})`

    async function historicalState() {
      return {
        revisions: await app`select * from word_revisions where word_id = ${wordId}`,
        senses: await app`select * from word_senses where word_revision_id = ${revisionId}`,
        memberships: await app`select * from wordbook_words where word_id = ${wordId}`,
        releases: await app`select * from wordbook_releases where id = ${releaseId}`,
        items: await app`select * from wordbook_release_items where release_id = ${releaseId}`,
        accounts: await app`select * from learner_accounts where id = ${accountId}`,
        sessions: await app`select * from learning_training_sessions
          where account_id = ${accountId} order by id`,
        questions: await app`select * from learning_session_questions
          where session_id = ${sessionId} order by id`,
        events: await app`select * from learning_events
          where account_id = ${accountId} order by id`,
        completions: await app`select * from learning_word_completions
          where account_id = ${accountId} order by id`,
      }
    }
    const before = await historicalState()
    expect(before.sessions).toHaveLength(1)
    expect(before.questions).toHaveLength(1)
    expect(before.events).toHaveLength(2)
    expect(before.completions).toHaveLength(1)
    const counts = await productionCounts()
    await content.updateWord(wordId, { lemma: `${lemma} renamed` }, actor())
    expect(await historicalState()).toEqual(before)
    await content.setWordArchived(wordId, true, actor())
    expect(await historicalState()).toEqual(before)
    expect(
      (await content.listBaseWords({ query: lemma, archived: 'archived' }, actor())).items,
    ).toMatchObject([{ id: wordId, lemma: `${lemma} renamed` }])
    await content.setWordArchived(wordId, false, actor())
    expect(await historicalState()).toEqual(before)
    const other = await register(randomUUID())
    const original = await storedWord(wordId)
    expect(await content.archiveWords([other, wordId], actor())).toEqual({ archivedCount: 2 })
    expect(await storedWord(wordId)).toEqual({
      ...original,
      archived_at: expect.any(Date),
      updated_at: expect.any(Date),
    })
    expect(await historicalState()).toEqual(before)
    expect(await productionCounts()).toEqual(counts)
  })
})
